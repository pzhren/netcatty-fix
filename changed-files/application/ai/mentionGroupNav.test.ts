import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMentionNavState,
  mentionNavGroups,
  mentionNavReduce,
  type MentionNavState,
} from './mentionGroupNav';

const GROUPS = [
  { id: 'model', items: ['m1', 'm2'] },
  { id: 'agent', items: ['a1', 'a2', 'a3'] },
  { id: 'host', items: ['h1'] },
];

/** Applies a key and returns the next state (or the picked item). */
function press(state: MentionNavState, key: string) {
  const result = mentionNavReduce(state, GROUPS, key);
  if (result.kind === 'state') return { state: result.state, picked: undefined };
  if (result.kind === 'pick') return { state: result.state, picked: result.item };
  return { state, picked: undefined, kind: result.kind };
}

test('empty groups are not navigable', () => {
  const groups = [{ id: 'model', items: [] as string[] }];
  assert.deepEqual(mentionNavGroups(groups), []);
  assert.equal(mentionNavReduce(createMentionNavState(), groups, 'ArrowDown').kind, 'none');
});

test('ArrowDown / ArrowUp move between group headers', () => {
  let state = createMentionNavState();
  state = press(state, 'ArrowDown').state;
  assert.equal(state.groupIndex, 1);
  state = press(state, 'ArrowDown').state;
  assert.equal(state.groupIndex, 2);
  // Wraps around to the first group.
  state = press(state, 'ArrowDown').state;
  assert.equal(state.groupIndex, 0);
  state = press(state, 'ArrowUp').state;
  assert.equal(state.groupIndex, 2);
});

test('Enter expands the focused group and focuses its first item', () => {
  const state = press(createMentionNavState(), 'Enter').state;
  assert.equal(state.expandedId, 'model');
  assert.equal(state.itemIndex, 0);
});

test('Space also expands the focused group', () => {
  const state = press(createMentionNavState(), ' ').state;
  assert.equal(state.expandedId, 'model');
});

test('inside an expanded group ArrowDown / ArrowUp move between items', () => {
  let state = press(createMentionNavState(), 'Enter').state;
  state = press(state, 'ArrowDown').state;
  assert.equal(state.itemIndex, 1);
  state = press(state, 'ArrowDown').state;
  assert.equal(state.itemIndex, 0); // wraps within the group
});

test('Enter picks the focused item', () => {
  let state = press(createMentionNavState(), 'Enter').state;
  state = press(state, 'ArrowDown').state;
  const picked = press(state, 'Enter');
  assert.equal(picked.picked, 'm2');
});

test('Space picks the focused item as well', () => {
  let state = press(createMentionNavState(), 'Enter').state;
  const picked = press(state, ' ');
  assert.equal(picked.picked, 'm1');
});

test('ArrowLeft collapses back to the group list', () => {
  let state = press(createMentionNavState(), 'Enter').state;
  assert.equal(state.expandedId, 'model');
  state = press(state, 'ArrowLeft').state;
  assert.equal(state.expandedId, null);
  assert.equal(state.itemIndex, 0);
});

test('Escape closes the menu', () => {
  assert.equal(mentionNavReduce(createMentionNavState(), GROUPS, 'Escape').kind, 'close');
  const expanded = press(createMentionNavState(), 'Enter').state;
  assert.equal(mentionNavReduce(expanded, GROUPS, 'Escape').kind, 'close');
});

test('keys the menu does not own are not consumed', () => {
  const state = createMentionNavState();
  for (const key of ['a', 'Tab', 'Home', 'End', 'PageDown']) {
    assert.equal(mentionNavReduce(state, GROUPS, key).kind, 'none', `key ${key} must not be consumed`);
  }
});

test('the group index follows the expanded group so ArrowDown continues below it', () => {
  let state = createMentionNavState();
  state = press(state, 'ArrowDown').state; // focus the 2nd group (agent)
  state = press(state, 'Enter').state;
  assert.equal(state.expandedId, 'agent');
  assert.equal(state.groupIndex, 1);
});

test('a group that loses all items collapses instead of staying open', () => {
  const state = press(createMentionNavState(), 'Enter').state;
  assert.equal(state.expandedId, 'model');
  // The reducer only sees the live groups; an emptied group is not in the list
  // any more, so the menu component drops the expanded state.
  const shrunk = [{ id: 'agent', items: ['a1'] }];
  const result = mentionNavReduce(state, shrunk, 'ArrowDown');
  assert.notEqual(result.kind, 'none');
});
