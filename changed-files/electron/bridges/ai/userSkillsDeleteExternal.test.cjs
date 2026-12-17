/* Tests for deleteExternalAgentSkill path-safety, using a temp USERPROFILE. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-skills-'));
const realHomedir = os.homedir;
os.homedir = () => tmpHome;
const { deleteExternalAgentSkill } = require('./userSkills.cjs');
os.homedir = realHomedir;

function makeSkill(agentDir, name, withSymlink = false) {
  const dir = path.join(tmpHome, agentDir, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: test\n---\nhi');
  if (withSymlink) {
    try {
      const link = path.join(tmpHome, agentDir, 'skills', name + '-link');
      fs.symlinkSync(dir, link, 'dir');
      return link;
    } catch {
      return null; // sandbox may forbid symlinks
    }
  }
  return dir;
}

test('deletes a valid external skill folder', async () => {
  makeSkill('.codex', 'demo-skill');
  const result = await deleteExternalAgentSkill('codex:demo-skill');
  assert.equal(result.ok, true);
  assert.ok(!fs.existsSync(path.join(tmpHome, '.codex', 'skills', 'demo-skill')));
});

test('rejects unknown agent id', async () => {
  const result = await deleteExternalAgentSkill('nope:foo');
  assert.equal(result.ok, false);
});

test('rejects malformed ids and traversal', async () => {
  for (const bad of ['', 'codex', 'codex:', 'codex:.hidden', 'codex:foo/bar', 'codex:foo\\bar', 'codex:..\\escape', 'codex:a..b/..']) {
    const result = await deleteExternalAgentSkill(bad);
    assert.equal(result.ok, false, `should reject ${JSON.stringify(bad)}`);
  }
});

test('rejects missing SKILL.md', async () => {
  const dir = path.join(tmpHome, '.claude', 'skills', 'noskill');
  fs.mkdirSync(dir, { recursive: true });
  const result = await deleteExternalAgentSkill('claude:noskill');
  assert.equal(result.ok, false);
  assert.ok(fs.existsSync(dir));
});

test('unlinks symlinked skill without touching target', async () => {
  const link = makeSkill('.gemini', 'linked-skill', true);
  if (!link) return; // symlink unsupported in sandbox — skip
  const result = await deleteExternalAgentSkill('gemini:linked-skill-link');
  assert.equal(result.ok, true);
  assert.ok(!fs.existsSync(link));
  assert.ok(fs.existsSync(path.join(tmpHome, '.gemini', 'skills', 'linked-skill')));
});
