// dev ↔ packaged OSCrypt 密钥共享逻辑的单元测试（纯文件操作，不启动 Electron）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { shareOsCryptKeyWithPackaged, packagedUserDataCandidates } = require("./devOsCryptShare.cjs");

const makeApp = (userData) => ({ getPath: (name) => (name === "userData" ? userData : "") });

function seed(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

function withTempTree(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oscrypt-"));
  try {
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("候选目录包含 userData 父级与同级 Netcatty", () => {
  withTempTree((root) => {
    const dev = path.join(root, "Netcatty", "dev");
    const candidates = packagedUserDataCandidates(dev);
    assert.ok(candidates.includes(path.join(root, "Netcatty")), "should include parent");
    assert.ok(!candidates.includes(dev), "must exclude dev itself");
  });
});

test("dev 无密钥时从打包版 Local State 继承 os_crypt", () => {
  withTempTree((root) => {
    const packaged = path.join(root, "Netcatty");
    const dev = path.join(packaged, "dev");
    seed(path.join(packaged, "Local State"), {
      os_crypt: { encrypted_key: "PACKAGED_KEY", audit_enabled: true },
      unrelated: { keep: true },
    });
    const result = shareOsCryptKeyWithPackaged(makeApp(dev), { log: () => {} });
    assert.equal(result.shared, true);
    const devState = JSON.parse(fs.readFileSync(path.join(dev, "Local State"), "utf8"));
    assert.equal(devState.os_crypt.encrypted_key, "PACKAGED_KEY");
  });
});

test("dev 已有自己的密钥时绝不覆盖", () => {
  withTempTree((root) => {
    const packaged = path.join(root, "Netcatty");
    const dev = path.join(packaged, "dev");
    seed(path.join(packaged, "Local State"), { os_crypt: { encrypted_key: "PACKAGED_KEY" } });
    seed(path.join(dev, "Local State"), { os_crypt: { encrypted_key: "DEV_OWN_KEY" } });
    const result = shareOsCryptKeyWithPackaged(makeApp(dev), { log: () => {} });
    assert.equal(result.shared, false);
    assert.equal(result.reason, "dev-key-present");
    const devState = JSON.parse(fs.readFileSync(path.join(dev, "Local State"), "utf8"));
    assert.equal(devState.os_crypt.encrypted_key, "DEV_OWN_KEY");
  });
});

test("确认 dev 密钥解不开打包版数据时强制换成打包版密钥", () => {
  withTempTree((root) => {
    const packaged = path.join(root, "Netcatty");
    const dev = path.join(packaged, "dev");
    seed(path.join(packaged, "Local State"), { os_crypt: { encrypted_key: "PACKAGED_KEY" } });
    seed(path.join(dev, "Local State"), { os_crypt: { encrypted_key: "DEV_OWN_KEY" } });
    const result = shareOsCryptKeyWithPackaged(makeApp(dev), {
      log: () => {},
      devKeyAlreadyWorks: false,
    });
    assert.equal(result.shared, true);
    const devState = JSON.parse(fs.readFileSync(path.join(dev, "Local State"), "utf8"));
    assert.equal(devState.os_crypt.encrypted_key, "PACKAGED_KEY");
  });
});

test("打包版没有密钥时安全跳过", () => {
  withTempTree((root) => {
    const dev = path.join(root, "Netcatty", "dev");
    seed(path.join(root, "Netcatty", "Local State"), { os_crypt: {} });
    const result = shareOsCryptKeyWithPackaged(makeApp(dev), { log: () => {} });
    assert.equal(result.shared, false);
    assert.equal(result.reason, "no-packaged-key");
  });
});

test("保留 dev 自己的其它 Local State 字段", () => {
  withTempTree((root) => {
    const packaged = path.join(root, "Netcatty");
    const dev = path.join(packaged, "dev");
    seed(path.join(packaged, "Local State"), { os_crypt: { encrypted_key: "PACKAGED_KEY" } });
    seed(path.join(dev, "Local State"), { other_pref: 42 });
    shareOsCryptKeyWithPackaged(makeApp(dev), { log: () => {} });
    const devState = JSON.parse(fs.readFileSync(path.join(dev, "Local State"), "utf8"));
    assert.equal(devState.other_pref, 42);
    assert.equal(devState.os_crypt.encrypted_key, "PACKAGED_KEY");
  });
});
