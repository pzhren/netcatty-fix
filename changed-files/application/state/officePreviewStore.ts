/**
 * Shared state for inline document previews (OfficePreviewPanel).
 *
 * 2026-12-07: previews used to be a body-level fixed overlay with its own
 * private tab strip (OfficePreviewHost), which covered the AI workbench
 * composer. The workbench folder panel now renders these tabs inline —
 * alongside the "工作文件夹" / 🌐 browser entries — so the panel and the
 * preview share ONE tab bar and the preview never covers the input box.
 *
 * The store is intentionally tiny and framework-free (module singleton +
 * subscribe), matching sidePanelLiveStore conventions. The global host in
 * AppShell still listens for `netcatty:office-preview` and funnels events here,
 * so a preview can be opened from any view.
 */

export interface OfficePreviewTab {
  path: string;
  name: string;
}

const MAX_TABS = 10;

interface OfficePreviewState {
  tabs: OfficePreviewTab[];
  activePath: string;
}

let state: OfficePreviewState = { tabs: [], activePath: '' };
const listeners = new Set<() => void>();

type Listener = () => void;

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeOfficePreview(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getOfficePreviewSnapshot(): OfficePreviewState {
  return state;
}

/** Open (or re-activate) a file preview tab. */
export function openOfficePreview(path: string, name: string): void {
  const exists = state.tabs.some((tab) => tab.path === path);
  const tabs = exists
    ? state.tabs
    : [...state.tabs, { path, name }].slice(-MAX_TABS);
  state = { tabs, activePath: path };
  emit();
}

export function activateOfficePreview(path: string): void {
  if (!state.tabs.some((tab) => tab.path === path)) return;
  if (state.activePath === path) return;
  state = { ...state, activePath: path };
  emit();
}

export function closeOfficePreviewTab(path: string): void {
  const index = state.tabs.findIndex((tab) => tab.path === path);
  if (index < 0) return;
  const tabs = state.tabs.filter((tab) => tab.path !== path);
  const activePath = state.activePath === path
    ? (tabs[Math.min(index, tabs.length - 1)]?.path ?? '')
    : state.activePath;
  state = { tabs, activePath };
  emit();
}

export function closeAllOfficePreviews(): void {
  if (!state.tabs.length && !state.activePath) return;
  state = { tabs: [], activePath: '' };
  emit();
}
