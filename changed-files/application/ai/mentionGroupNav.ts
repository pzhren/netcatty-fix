/**
 * Keyboard navigation state machine for the grouped @mention menu
 * (2026-12-24).
 *
 * The menu is rendered in a portal and does not own the textarea focus, so the
 * composer forwards key presses to it. The navigation rules live here as a
 * pure reducer so they can be tested without a DOM.
 *
 * Rules (user request: "出来列表之后应该支持上下键选择模型/agent，回车展开
 * 列表，再回车/空格选中"):
 *  - collapsed: Up/Down move between group headers;
 *  - collapsed: Enter / Space expands the focused group;
 *  - expanded:  Up/Down move between the items of the open group;
 *  - expanded:  Enter / Space picks the focused item;
 *  - expanded:  Left collapses back to the group list;
 *  - any:       Escape closes the menu.
 */

export interface MentionNavGroup {
  id: string;
  items: unknown[];
}

export interface MentionNavState {
  /** Id of the expanded group, or null when all groups are collapsed. */
  expandedId: string | null;
  /** Index of the focused group header. */
  groupIndex: number;
  /** Index of the focused item inside the expanded group. */
  itemIndex: number;
}

export interface MentionNavAction {
  type: 'expand' | 'collapse' | 'move-group' | 'move-item' | 'pick';
  /** Group id for 'expand' / 'collapse'. */
  groupId?: string;
  /** Item payload for 'pick'. */
  item?: unknown;
}

export type MentionNavResult =
  | { kind: 'state'; state: MentionNavState }
  | { kind: 'pick'; item: unknown; state: MentionNavState }
  | { kind: 'close' }
  | { kind: 'none' };

export function createMentionNavState(expandedId: string | null = null): MentionNavState {
  return { expandedId, groupIndex: 0, itemIndex: 0 };
}

/** Groups that actually have items — empty groups are not navigable. */
export function mentionNavGroups<T extends MentionNavGroup>(groups: readonly T[]): T[] {
  return groups.filter((group) => group.items.length > 0);
}

export function mentionNavReduce(
  state: MentionNavState,
  groups: readonly MentionNavGroup[],
  key: string,
): MentionNavResult {
  const list = mentionNavGroups(groups);
  if (!list.length) return { kind: 'none' };
  if (key === 'Escape') return { kind: 'close' };

  const openIndex = state.expandedId
    ? list.findIndex((group) => group.id === state.expandedId)
    : -1;
  const openGroup = openIndex >= 0 ? list[openIndex] : null;

  if (!openGroup) {
    if (key === 'ArrowDown') {
      return { kind: 'state', state: { ...state, groupIndex: (state.groupIndex + 1) % list.length } };
    }
    if (key === 'ArrowUp') {
      return { kind: 'state', state: { ...state, groupIndex: (state.groupIndex - 1 + list.length) % list.length } };
    }
    if (key === 'Enter' || key === ' ') {
      const group = list[state.groupIndex];
      if (!group) return { kind: 'none' };
      return {
        kind: 'state',
        state: { expandedId: group.id, groupIndex: state.groupIndex, itemIndex: 0 },
      };
    }
    return { kind: 'none' };
  }

  if (key === 'ArrowDown') {
    return {
      kind: 'state',
      state: { ...state, itemIndex: (state.itemIndex + 1) % openGroup.items.length },
    };
  }
  if (key === 'ArrowUp') {
    return {
      kind: 'state',
      state: { ...state, itemIndex: (state.itemIndex - 1 + openGroup.items.length) % openGroup.items.length },
    };
  }
  if (key === 'Enter' || key === ' ') {
    const item = openGroup.items[state.itemIndex];
    if (item === undefined) return { kind: 'none' };
    return { kind: 'pick', item, state };
  }
  if (key === 'ArrowLeft') {
    return { kind: 'state', state: { ...state, expandedId: null, itemIndex: 0 } };
  }
  return { kind: 'none' };
}
