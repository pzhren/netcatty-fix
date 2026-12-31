import test from 'node:test';
import assert from 'node:assert/strict';
import { selectReusableHostSession, type ReusableHostSessionCandidate } from './reuseHostSession';

test('prefers AI-opened connected session over user interactive terminal on same host', () => {
  const sessions: ReusableHostSessionCandidate[] = [
    { id: 'user-1', hostId: 'h1', status: 'connected', protocol: 'ssh', origin: 'user' },
    { id: 'ai-1', hostId: 'h1', status: 'connected', protocol: 'ssh', origin: 'ai' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1' })?.id, 'ai-1');
});

test('reuses an already-connected user session when no AI session exists', () => {
  const sessions = [
    { id: 'disc', hostId: 'h1', status: 'disconnected', protocol: 'ssh' },
    { id: 'conn', hostId: 'h1', status: 'connected', protocol: 'ssh' },
    { id: 'other', hostId: 'h2', status: 'connected', protocol: 'ssh' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1' })?.id, 'conn');
});

test('preferredSessionId (current active window) wins over AI-owned sessions on the same host', () => {
  const sessions = [
    { id: 'ai-1', hostId: 'h1', status: 'connected', protocol: 'ssh', origin: 'ai' as const },
    { id: 'user-current', hostId: 'h1', status: 'connected', protocol: 'ssh', origin: 'user' as const },
  ];
  assert.equal(
    selectReusableHostSession(sessions, { id: 'h1' }, { preferredSessionId: 'user-current' })?.id,
    'user-current',
  );
});

test('reuses sessions with startupCommand instead of opening a duplicate tab', () => {
  const sessions = [
    { id: 'with-cmd', hostId: 'h1', status: 'connected', protocol: 'ssh', startupCommand: 'cd /data/proj && conda activate ml' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1' })?.id, 'with-cmd');
});

test('reuses connecting sessions to avoid concurrent fresh SSH dials', () => {
  const sessions = [
    { id: 'd', hostId: 'h1', status: 'disconnected', protocol: 'ssh' },
    { id: 'c', hostId: 'h1', status: 'connecting', protocol: 'ssh' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1' })?.id, 'c');
});

test('falls back to running-script sessions before opening a new connection', () => {
  const sessions = [
    { id: 'p', hostId: 'h1', status: 'connected', protocol: 'ssh', pendingScriptId: 'sp1' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1' })?.id, 'p');
});

test('matches by hostname:port when hostId differs (quick-connect / duplicate vault entries)', () => {
  const sessions = [
    { id: 'quick', hostId: 'ephemeral-xyz', hostname: 'lab.example.edu', port: 22, status: 'connected', protocol: 'ssh' },
  ];
  assert.equal(selectReusableHostSession(sessions, { id: 'h1', hostname: 'lab.example.edu', port: 22 })?.id, 'quick');
  assert.equal(selectReusableHostSession(sessions, { id: 'h1', hostname: 'lab.example.edu', port: 2222 }), null);
});

test('returns null only for serial targets, disconnected-only, local-shell, or other hosts', () => {
  assert.equal(selectReusableHostSession([
    { id: 'd', hostId: 'h1', status: 'disconnected' },
  ], { id: 'h1' }), null);
  assert.equal(selectReusableHostSession([
    { id: 's', hostId: 'h1', status: 'connected', protocol: 'serial' },
    { id: 'loc', hostId: 'h1', status: 'connected', localShell: 'powershell' },
  ], { id: 'h1' }), null);
  assert.equal(selectReusableHostSession([
    { id: 'ok', hostId: 'h1', status: 'connected' },
  ], { id: 'h1', protocol: 'serial' }), null);
});
