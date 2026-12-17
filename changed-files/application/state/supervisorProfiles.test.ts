import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { JSDOM } from 'jsdom';
import { act } from 'react';

import {
  AGENT_PROFILES_STORAGE_KEY,
  SUPERVISOR_PROFILE_STORAGE_KEY,
  useAgentProfiles,
  useSupervisorProfile,
} from './supervisorProfiles';
import { normalizeSupervisorProfile } from '../../infrastructure/ai/agentProfiles';

import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);
const { createRoot } = nodeRequire('react-dom/client') as typeof import('react-dom/client');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' });
const win = dom.window;

function install(name: string, value: unknown): void {
  if (!(name in globalThis)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
}
install('window', win);
install('document', win.document);
install('localStorage', win.localStorage);
install('navigator', win.navigator);
install('CustomEvent', win.CustomEvent);
install('Event', win.Event);
install('HTMLElement', win.HTMLElement);
install('Element', win.Element);
install('Node', win.Node);

function capture<T>(useHook: () => T): { current: T | null } {
  const box = { current: null as T | null };
  const rootNode = document.createElement('div');
  document.body.appendChild(rootNode);
  const root = createRoot(rootNode);
  function Probe(): React.ReactElement {
    const value = useHook();
    box.current = value;
    return React.createElement('div');
  }
  act(() => {
    root.render(React.createElement(Probe));
  });
  return {
    get current() {
      return box.current;
    },
  };
}

test('useAgentProfiles: empty by default, save persists and normalizes', () => {
  localStorage.removeItem(AGENT_PROFILES_STORAGE_KEY);
  const store = capture(() => useAgentProfiles());

  assert.deepEqual(store.current!.profiles, []);

  let saved = false;
  act(() => {
    saved = store.current!.save([
      { id: 'p_lead', displayName: 'Lead', role: 'lead', agentRef: 'catty' },
      { id: 'p_lead', displayName: 'Dup', role: 'executor', agentRef: 'x' },
      { id: 'p_exe', displayName: 'Exec', role: 'executor', agentRef: 'discovered_dsh', family: 'dsh' },
    ] as never);
  });
  assert.ok(saved);

  const raw = JSON.parse(localStorage.getItem(AGENT_PROFILES_STORAGE_KEY) as string);
  assert.deepEqual(raw.map((entry: { id: string }) => entry.id), ['p_lead', 'p_exe']);

  const store2 = capture(() => useAgentProfiles());
  assert.equal(store2.current!.profiles.length, 2);
  assert.equal(store2.current!.profiles[0].role, 'lead');
});

test('useAgentProfiles: save reflects the new name synchronously (no stale re-read)', () => {
  localStorage.removeItem(AGENT_PROFILES_STORAGE_KEY);
  const store = capture(() => useAgentProfiles());

  act(() => {
    store.current!.save([{ id: 'p1', displayName: 'A', role: 'lead', agentRef: 'catty' }] as never);
  });
  assert.equal(store.current!.profiles[0].displayName, 'A');

  // Clearing the name used to be reverted to the profile id by the deferred
  // storage-change event. It must be visible immediately after save.
  act(() => {
    store.current!.save([{ id: 'p1', displayName: '', role: 'lead', agentRef: 'catty' }] as never);
  });
  assert.equal(store.current!.profiles[0].displayName, '');
  assert.equal(JSON.parse(localStorage.getItem(AGENT_PROFILES_STORAGE_KEY) as string)[0].displayName, '');

  act(() => {
    store.current!.save([{ id: 'p1', displayName: ' 规划 助手 ', role: 'lead', agentRef: 'catty' }] as never);
  });
  assert.equal(store.current!.profiles[0].displayName, ' 规划 助手 ');
});

test('useSupervisorProfile: defaults to catty and round-trips agent kind', () => {
  localStorage.removeItem(SUPERVISOR_PROFILE_STORAGE_KEY);
  const store = capture(() => useSupervisorProfile());
  assert.deepEqual(store.current!.profile, { kind: 'catty' });

  act(() => {
    store.current!.save({ kind: 'agent', profileId: 'p_lead', modelId: 'gpt-5.2' });
  });
  const persisted = normalizeSupervisorProfile(JSON.parse(localStorage.getItem(SUPERVISOR_PROFILE_STORAGE_KEY) as string));
  assert.equal(persisted.kind, 'agent');
  assert.equal(persisted.profileId, 'p_lead');

  localStorage.setItem(SUPERVISOR_PROFILE_STORAGE_KEY, 'not-json');
  const fallback = capture(() => useSupervisorProfile());
  assert.deepEqual(fallback.current!.profile, { kind: 'catty' });
});
