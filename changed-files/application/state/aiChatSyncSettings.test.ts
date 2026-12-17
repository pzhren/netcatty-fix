import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Minimal localStorage stub backed by a Map.
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.has(key) ? this.map.get(key)! : null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
  key(): string | null { return null; }
  get length(): number { return this.map.size; }
}

describe('aiChatSyncSettings', () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = new MemoryStorage() as unknown as Storage;
  });

  it('defaults to enabled when nothing is stored', async () => {
    const mod = await import('./aiChatSyncSettings');
    assert.equal(mod.readChatSyncEnabled(), true);
  });

  it('persists an explicit off/on toggle', async () => {
    const mod = await import('./aiChatSyncSettings');
    mod.writeChatSyncEnabled(false);
    assert.equal(mod.readChatSyncEnabled(), false);
    mod.writeChatSyncEnabled(true);
    assert.equal(mod.readChatSyncEnabled(), true);
  });

  it('falls back to enabled when storage throws', async () => {
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem() { throw new Error('privacy mode'); },
    } as unknown as Storage;
    const mod = await import('./aiChatSyncSettings');
    assert.equal(mod.readChatSyncEnabled(), true);
  });
});
