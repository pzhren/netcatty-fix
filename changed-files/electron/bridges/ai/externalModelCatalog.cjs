/* eslint-disable no-undef */
/**
 * Read-only discovery of model catalogs that external CLI agents expose on
 * this machine.
 *
 * Local gateways (e.g. magpie) inject their model list into the agents'
 * own config files, so Netcatty can show the very same models the user sees
 * in `codex /model` and `claude /model`:
 *
 *   ~/.codex/config.toml      model_catalog_json = "magpie-desktop-models.json"
 *   ~/.codex/<catalog>.json   { models: [{ slug, display_name, visibility }] }
 *   ~/.claude/settings.json   { modelPicker: { options: [{ model, label }] } }
 *
 * Nothing is written, nothing is fetched over the network, and every failure
 * is swallowed so the built-in presets remain the fallback.
 */
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

// Gateway catalogs grow with every routed model and are already past 8 MB on
// a heavily-configured magpie install (388 models ≈ 8.5 MB). The old 8 MB cap
// silently dropped the whole Codex catalog, so Codex showed only its built-in
// presets while Claude showed the gateway list. 32 MB leaves plenty of headroom
// while still refusing obviously wrong paths.
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;

/** Read a top-level `key = "value"` assignment from a TOML-ish config file. */
function parseTopLevelString(content, key) {
  const text = String(content || "");
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(`^[ \\t]*${escaped}[ \\t]*=[ \\t]*"([^"]*)"`, "m"));
  if (!match) return "";
  return (match[1] || "").trim();
}

function safeModelList(entries) {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    const id = String(entry?.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name: String(entry?.name || id).trim(),
      description: String(entry?.description || "").trim(),
    });
  }
  return result;
}

function parseCodexCatalog(json) {
  const models = Array.isArray(json?.models) ? json.models : [];
  return safeModelList(
    models
      // `visibility: hide` entries (auto-review, legacy aliases) are not
      // offered by Codex's /model either.
      .filter((model) => model && model.visibility === "list" && typeof model.slug === "string")
      .map((model) => ({
        id: model.slug,
        name: model.display_name || model.slug,
        description: model.description || "",
      })),
  );
}

function parseClaudeSettings(json) {
  const options = Array.isArray(json?.modelPicker?.options) ? json.modelPicker.options : [];
  return safeModelList(
    options
      .filter((option) => option && typeof option.model === "string")
      .map((option) => ({
        id: option.model,
        name: option.label || option.model,
        description: option.description || "",
      })),
  );
}

/**
 * @param {object} [options]
 * @param {string} [options.homeDir]        override home directory (tests)
 * @param {string} [options.codexHome]      override CODEX_HOME (tests)
 * @param {string} [options.claudeHome]     override ~/.claude (tests)
 * @param {(p:string)=>Promise<string>} [options.readFile]
 * @param {(p:string)=>Promise<{size:number}>} [options.statFile]
 */
async function readExternalAgentModelCatalog(options = {}) {
  const home = options.homeDir || os.homedir();
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(home, ".codex");
  const claudeHome = options.claudeHome || path.join(home, ".claude");
  const readFile = options.readFile || ((file) => fsPromises.readFile(file, "utf8"));
  const statFile = options.statFile || ((file) => fsPromises.stat(file));
  const catalogs = { codex: [], claude: [] };
  const sources = [];
  /** Catalogs that were configured but rejected — useful in diagnostics. */
  const skipped = [];

  // --- Codex: config.toml points at a catalog JSON in CODEX_HOME. ---
  try {
    const configText = await readFile(path.join(codexHome, "config.toml"));
    const catalogName = parseTopLevelString(configText, "model_catalog_json");
    // Only plain filenames are accepted — never allow config to point the
    // reader at an arbitrary path outside CODEX_HOME.
    if (catalogName && /^[A-Za-z0-9._-]+$/.test(catalogName)) {
      const catalogPath = path.join(codexHome, catalogName);
      const info = await statFile(catalogPath);
      const size = Number(info?.size || 0);
      if (size <= MAX_CATALOG_BYTES) {
        catalogs.codex = parseCodexCatalog(JSON.parse(await readFile(catalogPath)));
        sources.push({ backend: "codex", path: catalogPath, count: catalogs.codex.length });
      } else {
        // Surface the skip instead of degrading to an empty list (that used to
        // look identical to "no catalog configured").
        skipped.push({ backend: "codex", path: catalogPath, reason: "too-large", size });
      }
    } else if (catalogName) {
      skipped.push({ backend: "codex", path: path.join(codexHome, catalogName), reason: "unsafe-name" });
    }
  } catch {
    // No config / no catalog / malformed JSON: built-in presets stay in use.
  }

  // --- Claude Code: magpie writes modelPicker.options into settings.json. ---
  try {
    const settingsPath = path.join(claudeHome, "settings.json");
    catalogs.claude = parseClaudeSettings(JSON.parse(await readFile(settingsPath)));
    sources.push({ backend: "claude", path: settingsPath, count: catalogs.claude.length });
  } catch {
    // ditto
  }

  return {
    ok: true,
    catalogs,
    sources,
    skipped,
    count: catalogs.codex.length + catalogs.claude.length,
  };
}

module.exports = {
  MAX_CATALOG_BYTES,
  parseTopLevelString,
  parseCodexCatalog,
  parseClaudeSettings,
  readExternalAgentModelCatalog,
};
