/**
 * Dev ↔ packaged OSCrypt key sharing.
 *
 * Why this exists
 * ---------------
 * On Windows, Chromium protects every `os_crypt` blob (cookies, and Electron's
 * `safeStorage.encryptString`) with a random master key. That master key lives in
 * `<userData>/Local State` under `os_crypt.encrypted_key`, wrapped with DPAPI.
 *
 * The dev build deliberately uses its own userData (`<userData>/dev`), which means
 * Chromium provisions a *second, unrelated* master key for it. Any `enc:v1:` field
 * written by the packaged app (SSH private keys, tokens, ...) is then undecryptable
 * in dev: `safeStorage.decryptString` throws and the caller keeps the ciphertext.
 * Symptom: dev cannot authenticate to any SSH host while the packaged build is fine.
 *
 * The fix is to give the dev profile the packaged profile's master key by copying the
 * `os_crypt` section of `Local State`. No secrets are copied — the same DPAPI-wrapped
 * key is simply referenced from two directories — and business data stays isolated.
 *
 * Safety: this runs before `app.whenReady()`, while the Local State is not yet opened
 * by Chromium. It never overwrites an existing key; it only seeds a missing one.
 */

const fs = require("node:fs");
const path = require("node:path");

const LOCAL_STATE_FILE = "Local State";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The DPAPI-wrapped OSCrypt master key stored in a profile's Local State. */
function readOsCryptKey(userDataDir) {
  const state = readJson(path.join(userDataDir, LOCAL_STATE_FILE));
  return state?.os_crypt?.encrypted_key || null;
}

/** Candidate userData roots that may hold the packaged app's Local State. */
function packagedUserDataCandidates(devUserData) {
  const candidates = new Set();
  // `<userData>/dev` → `<userData>` is the usual layout (dev setPath appends "dev").
  const parent = path.dirname(devUserData);
  if (parent && parent !== devUserData) candidates.add(parent);
  // Portable / renamed installs: sibling "Netcatty" folder under Roaming.
  const roaming = path.dirname(path.dirname(devUserData));
  if (roaming) {
    candidates.add(path.join(roaming, "Netcatty"));
    candidates.add(path.join(roaming, "netcatty"));
  }
  candidates.delete(devUserData);
  return [...candidates];
}

/**
 * Copy the packaged profile's `os_crypt` section into the dev profile.
 *
 * When `devKeyAlreadyWorks` is true the dev profile can decrypt packaged data, so
 * there is nothing to do. When it is false the dev key is a *different* master key
 * (Chromium provisioned one for the dev userData), and every credential written by
 * the packaged build is unreadable — that is exactly the case we must repair.
 *
 * @param {import('electron').App} app
 * @param {{ log?: (message: string) => void, devKeyAlreadyWorks?: boolean }} [options]
 * @returns {{ shared: boolean, reason: string, from?: string }}
 */
function shareOsCryptKeyWithPackaged(app, options = {}) {
  const log = options.log || ((message) => console.info(`[Main] ${message}`));
  if (process.platform !== "win32" && process.platform !== "linux" && process.platform !== "darwin") {
    return { shared: false, reason: "unsupported-platform" };
  }

  const devUserData = app.getPath("userData");
  const devLocalStatePath = path.join(devUserData, LOCAL_STATE_FILE);

  const devState = readJson(devLocalStatePath) || {};
  const devKey = devState?.os_crypt?.encrypted_key;
  if (devKey && options.devKeyAlreadyWorks !== false) {
    // Either the caller proved the dev key already reads packaged credentials,
    // or it did not probe at all — never clobber a working key.
    return { shared: false, reason: "dev-key-present" };
  }

  for (const root of packagedUserDataCandidates(devUserData)) {
    const sourcePath = path.join(root, LOCAL_STATE_FILE);
    const sourceState = readJson(sourcePath);
    const sourceKey = sourceState?.os_crypt?.encrypted_key;
    if (!sourceKey) continue;

    try {
      const next = {
        ...(devState && typeof devState === "object" ? devState : {}),
        os_crypt: { ...(devState?.os_crypt || {}), ...sourceState.os_crypt },
      };
      fs.mkdirSync(devUserData, { recursive: true });
      fs.writeFileSync(devLocalStatePath, JSON.stringify(next), "utf8");
      log(`dev OSCrypt key shared from ${sourcePath}`);
      return { shared: true, reason: "seeded", from: sourcePath };
    } catch (error) {
      log(`dev OSCrypt key share failed: ${error?.message || error}`);
      return { shared: false, reason: "write-failed" };
    }
  }

  return { shared: false, reason: "no-packaged-key" };
}

module.exports = {
  LOCAL_STATE_FILE,
  packagedUserDataCandidates,
  readOsCryptKey,
  shareOsCryptKeyWithPackaged,
};
