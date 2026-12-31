/**
 * MentionGroupedMenu — collapsible grouped @mention picker.
 *
 * 2026-12-23 user request: typing "@" must show a *collapsed* list of groups
 * (Agent 列表 / 主机列表 / 文件列表), default all collapsed, instead of a long
 * flat list of hosts. Clicking a group header expands only that group.
 *
 * 2026-12-24 user request: the list must be fully keyboard operable —
 * Up/Down move between groups, Enter (or Space) expands the focused group,
 * then Up/Down move between its items and Enter/Space picks one. The menu
 * therefore keeps its own focus state and exposes an imperative handle so the
 * composer can forward key events to it (the menu is rendered in a portal and
 * does not own the textarea focus).
 *
 * The navigation rules live in `application/ai/mentionGroupNav.ts` as a pure
 * reducer so they can be tested without a DOM.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from 'react';
import {
  createMentionNavState,
  mentionNavGroups,
  mentionNavReduce,
  type MentionNavState,
} from '../../application/ai/mentionGroupNav';

export interface MentionGroupItem {
  id: string;
  label: string;
  sublabel?: string;
  /** Show a green/gray connection dot (used for hosts). */
  connected?: boolean;
  onPick: () => void;
}

export interface MentionGroupSpec {
  id: 'model' | 'agent' | 'host' | 'file';
  label: string;
  icon: string;
  items: MentionGroupItem[];
}

export interface MentionGroupedMenuProps {
  groups: MentionGroupSpec[];
  /** Group expanded initially (e.g. when opened from the "+" menu item). */
  defaultExpanded?: MentionGroupSpec['id'] | null;
  style: React.CSSProperties;
  onClose: () => void;
}

/**
 * Imperative handle the composer uses to forward key presses.
 *
 * `handleKey` returns true when it consumed the key, so the caller knows to
 * `preventDefault()` (notably for Enter, which would otherwise send the
 * message).
 */
export interface MentionGroupedMenuHandle {
  handleKey: (key: string, shiftKey?: boolean) => boolean;
  /** Scrolls the focused row into view. */
  syncScroll: () => void;
}

export const MentionGroupedMenu = forwardRef<MentionGroupedMenuHandle, MentionGroupedMenuProps>(
  function MentionGroupedMenu(
    { groups, defaultExpanded = null, style, onClose },
    ref,
  ) {
    const [nav, setNav] = useState<MentionNavState>(
      () => createMentionNavState(defaultExpanded),
    );
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

    const nonEmpty = useMemo(() => mentionNavGroups(groups), [groups]);
    const openGroup = nav.expandedId
      ? nonEmpty.find((group) => group.id === nav.expandedId) ?? null
      : null;

    // A group that disappears (e.g. the workspace was cleared) must not keep
    // the expanded state or the focus on a row that no longer exists.
    useEffect(() => {
      if (!nonEmpty.length) return;
      setNav((prev) => {
        const next = { ...prev };
        if (next.expandedId && !nonEmpty.some((group) => group.id === next.expandedId)) {
          next.expandedId = null;
          next.itemIndex = 0;
        }
        if (next.groupIndex >= nonEmpty.length) next.groupIndex = nonEmpty.length - 1;
        if (openGroup && next.itemIndex >= openGroup.items.length) {
          next.itemIndex = Math.max(0, openGroup.items.length - 1);
        }
        return next;
      });
    }, [nonEmpty, openGroup]);

    const scrollActiveIntoView = useCallback(() => {
      const el = itemRefs.current[nav.itemIndex];
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    }, [nav.itemIndex]);

    useEffect(() => {
      scrollActiveIntoView();
    }, [scrollActiveIntoView, nav.itemIndex, nav.groupIndex, nav.expandedId]);

    useImperativeHandle(ref, () => ({
      handleKey: (key) => {
        const result = mentionNavReduce(nav, nonEmpty, key);
        if (result.kind === 'none') return false;
        if (result.kind === 'close') {
          onClose();
          return true;
        }
        if (result.kind === 'pick') {
          const item = result.item as MentionGroupItem | undefined;
          item?.onPick();
          onClose();
          return true;
        }
        setNav(result.state);
        return true;
      },
      syncScroll: scrollActiveIntoView,
    }), [nav, nonEmpty, onClose, scrollActiveIntoView]);

    if (nonEmpty.length === 0) return null;

    return (
      <div
        role="menu"
        data-mention-grouped-menu="true"
        className="fixed z-[1000] w-[260px] overflow-hidden rounded-lg border border-border/50 bg-popover shadow-lg"
        style={style}
      >
        {nonEmpty.map((group, groupIndex) => {
          const isOpen = nav.expandedId === group.id;
          const isGroupActive = !openGroup && groupIndex === nav.groupIndex;
          return (
            <div key={group.id} data-mention-group={group.id} className="border-b border-border/40 last:border-b-0">
              <button
                type="button"
                role="menuitem"
                data-mention-group-toggle={group.id}
                data-mention-group-active={isGroupActive ? 'true' : undefined}
                aria-expanded={isOpen}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setNav((prev) => ({
                    ...prev,
                    expandedId: isOpen ? null : group.id,
                    groupIndex,
                    itemIndex: 0,
                  }));
                }}
                onMouseEnter={() => setNav((prev) => (prev.groupIndex === groupIndex ? prev : { ...prev, groupIndex }))}
                className={`flex w-full items-center gap-2 px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${
                  isGroupActive ? 'bg-muted/40 text-foreground' : 'text-foreground/90 hover:bg-muted/40'
                }`}
              >
                <span className="shrink-0 text-[12px]">{group.icon}</span>
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/60">{group.items.length}</span>
                {isOpen ? <ChevronDown size={12} className="shrink-0 text-muted-foreground/60" /> : <ChevronRight size={12} className="shrink-0 text-muted-foreground/60" />}
              </button>
              {isOpen && (
                <div role="listbox" aria-label={group.label} className="max-h-[220px] overflow-y-auto border-t border-border/40 bg-background/40 p-1">
                  {group.items.map((item, itemIndex) => {
                    const isActive = itemIndex === nav.itemIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        data-mention-group-item={item.id}
                        data-mention-group-item-active={isActive ? 'true' : undefined}
                        aria-selected={isActive}
                        ref={(el) => { itemRefs.current[itemIndex] = el; }}
                        onMouseEnter={() => setNav((prev) => (prev.itemIndex === itemIndex ? prev : { ...prev, itemIndex }))}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          item.onPick();
                          onClose();
                        }}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors ${
                          isActive ? 'bg-muted/50 text-foreground' : 'text-foreground/90 hover:bg-muted/50'
                        }`}
                      >
                        {item.connected !== undefined && (
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${item.connected ? 'bg-green-500' : 'bg-muted-foreground/30'}`} />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{item.label}</span>
                          {item.sublabel && (
                            <span className="block truncate text-[10px] text-muted-foreground/60">{item.sublabel}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  },
);
