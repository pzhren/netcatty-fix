import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initProviderDecryptionImpl,
  getConnectedAdapterImpl,
  handleStorageEventImpl,
  loadProviderConnectionImpl,
} from './stateAndSecurityMethods.ts';
import { SYNC_STORAGE_KEYS } from '../../../domain/sync.ts';
import { makeEncryptedCredentialPlaceholder } from '../../../domain/credentialsTestFixtures.ts';

const encFixture = makeEncryptedCredentialPlaceholder('github-secret');
const PLAIN_TOKEN = 'gho_test_plain_token_1234567890';

function setupManager(opts: { storedTokens: Record<string, unknown>; decryptImpl: (v: string) => Promise<string> }) {
  const storage = new Map<string, unknown>([
    [SYNC_STORAGE_KEYS.PROVIDER_GITHUB, {
      provider: 'github',
      tokens: opts.storedTokens,
      resourceId: 'gist-123',
      status: 'connected',
      account: { id: 'u1', name: 'Andy Lynd' },
    }],
  ]);
  const fakeLocalStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    localStorage: fakeLocalStorage,
    addEventListener() {},
    removeEventListener() {},
    netcatty: {
      credentialsDecrypt: async (v: string) => opts.decryptImpl(v),
      credentialsEncrypt: async (v: string) => v,
    },
  };

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const manager: Record<string, unknown> = {
    state: { providers: {} },
    providerWriteSeq: {} as Record<string, number>,
    providerDecryptSeq: { github: 0, google: 0, onedrive: 0, webdav: 0, s3: 0 } as Record<string, number>,
    providerDecrypted: { github: false, google: false, onedrive: false, webdav: false, s3: false } as Record<string, boolean>,
    providerAuthAttemptSeq: {} as Record<string, number>,
    providerAuthRestoreState: {},
    adapters: new Map(),
    decryptionReady: Promise.resolve(),
    hasStorageListener: false,
    providerDecryptRetryDelayMs: 10,
    loadFromStorage: (key: string) => storage.get(key) ?? null,
    saveToStorage: (key: string, value: unknown) => { storage.set(key, value); return true; },
    removeFromStorage: (key: string) => { storage.delete(key); },
    loadProviderConnection(provider: string) { return loadProviderConnectionImpl.call(this, provider); },
    isActiveAuthAttempt: () => true,
    notifyStateChange() {},
    notify() {},
    emit() {},
  };

  return {
    manager,
    storage,
    setDecryptImpl(fn: (v: string) => Promise<string>) {
      ((globalThis as Record<string, unknown>).window as Record<string, Record<string, unknown>>).netcatty.credentialsDecrypt = fn;
    },
    trackTimer(fn: () => void, ms: number) { const t = setTimeout(fn, ms); timers.add(t); return t; },
    cleanup() {
      for (const t of timers) clearTimeout(t);
      (globalThis as Record<string, unknown>).window = prevWindow;
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('startup decryption failure keeps providerDecrypted=false and auto-retries to plaintext', async (t) => {
  let calls = 0;
  const env = setupManager({
    storedTokens: { accessToken: encFixture, tokenType: 'Bearer' },
    decryptImpl: async () => { calls += 1; if (calls <= 2) throw new Error('ipc not ready'); return PLAIN_TOKEN; },
  });
  t.after(() => env.cleanup());

  await initProviderDecryptionImpl.call(env.manager);

  assert.equal((env.manager.providerDecrypted as Record<string, boolean>).github, false, 'must NOT mark providerDecrypted=true while token is still ciphertext');

  // Allow background retry to complete (interval 10ms in stub).
  for (let i = 0; i < 40 && (env.manager.providerDecrypted as Record<string, boolean>).github !== true; i++) {
    await sleep(10);
  }
  const tokens = (env.manager.state as { providers: { github: { tokens: { accessToken: string } } } }).providers.github.tokens;
  assert.equal(tokens.accessToken, PLAIN_TOKEN, 'background retry should restore plaintext token without user reconnect');
  assert.equal((env.manager.providerDecrypted as Record<string, boolean>).github, true);
});

test('getConnectedAdapter re-decrypts instead of passing enc:v1 ciphertext when flag was wrongly true', async (t) => {
  const env = setupManager({
    storedTokens: { accessToken: encFixture, tokenType: 'Bearer' },
    decryptImpl: async () => PLAIN_TOKEN,
  });
  t.after(() => env.cleanup());
  (env.manager.state as { providers: Record<string, unknown> }).providers.github = {
    provider: 'github', status: 'connected', resourceId: 'gist-123',
    tokens: { accessToken: encFixture, tokenType: 'Bearer' },
  };
  (env.manager.providerDecrypted as Record<string, boolean>).github = true; // stale/wrong flag

  const adapter = await getConnectedAdapterImpl.call(env.manager, 'github') as unknown as { accessToken: string };
  assert.equal(adapter.accessToken, PLAIN_TOKEN, 'adapter must never receive enc:v1 ciphertext as accessToken');
});

test('getConnectedAdapter refuses to build adapter when token cannot be decrypted (zero network calls)', async (t) => {
  const env = setupManager({
    storedTokens: { accessToken: encFixture, tokenType: 'Bearer' },
    decryptImpl: async () => { throw new Error('decrypt unavailable'); },
  });
  t.after(() => env.cleanup());
  (env.manager.state as { providers: Record<string, unknown> }).providers.github = {
    provider: 'github', status: 'connected', resourceId: 'gist-123',
    tokens: { accessToken: encFixture, tokenType: 'Bearer' },
  };
  (env.manager.providerDecrypted as Record<string, boolean>).github = false;

  await assert.rejects(
    () => getConnectedAdapterImpl.call(env.manager, 'github'),
    /decrypt|encrypted/i,
    'must throw a decryption-not-ready error instead of creating an adapter with ciphertext token',
  );
});

test('cross-window storage event never overwrites good in-memory plaintext token with unread ciphertext', async (t) => {
  const env = setupManager({
    storedTokens: { accessToken: encFixture, tokenType: 'Bearer' },
    decryptImpl: async () => { throw new Error('decrypt unavailable'); },
  });
  t.after(() => env.cleanup());
  (env.manager.state as { providers: Record<string, unknown> }).providers.github = {
    provider: 'github', status: 'connected', resourceId: 'gist-123',
    tokens: { accessToken: PLAIN_TOKEN, tokenType: 'Bearer' },
  };
  (env.manager.providerDecrypted as Record<string, boolean>).github = true;

  handleStorageEventImpl.call(env.manager, {
    key: SYNC_STORAGE_KEYS.PROVIDER_GITHUB,
    storageArea: ((globalThis as Record<string, unknown>).window as Record<string, unknown>).localStorage,
  } as unknown as StorageEvent);

  await sleep(50);
  const tokens = (env.manager.state as { providers: { github: { tokens: { accessToken: string } } } }).providers.github.tokens;
  assert.equal(tokens.accessToken, PLAIN_TOKEN, 'good plaintext token in memory must survive an unread cross-window ciphertext event');
});

test('end-to-end simulated app-restart: immediate concurrent sync fails safe, auto-recovery restores token without reconnect', async (t) => {
  let decryptHealthy = false;
  const env = setupManager({
    storedTokens: { accessToken: encFixture, tokenType: 'Bearer' },
    decryptImpl: async () => { if (!decryptHealthy) throw new Error('cold start crypto busy'); return PLAIN_TOKEN; },
  });
  t.after(() => env.cleanup());
  (env.manager.state as { providers: Record<string, unknown> }).providers.github = {
    provider: 'github', status: 'connected', resourceId: 'gist-123',
    tokens: { accessToken: encFixture, tokenType: 'Bearer' },
  };
  env.manager.decryptionReady = initProviderDecryptionImpl.call(env.manager);

  // Simulate startup auto-sync hitting immediately while decrypt is still cold:
  await assert.rejects(() => getConnectedAdapterImpl.call(env.manager, 'github'), /decryption not ready|still encrypted/i);
  assert.equal((env.manager.providerDecrypted as Record<string, boolean>).github, false);

  // Crypto becomes healthy shortly after startup (as happens after IPC/OS warm-up).
  decryptHealthy = true;
  let recoveredAdapter: { accessToken: string } | null = null;
  for (let i = 0; i < 50; i++) {
    await sleep(20);
    try {
      recoveredAdapter = await getConnectedAdapterImpl.call(env.manager, 'github') as unknown as { accessToken: string };
      break;
    } catch { /* still recovering */ }
  }
  assert.ok(recoveredAdapter, 'sync adapter must eventually be built without user reconnect');
  assert.equal(recoveredAdapter!.accessToken, PLAIN_TOKEN);
});
