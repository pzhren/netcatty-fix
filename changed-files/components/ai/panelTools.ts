type Translate = (key: string, params?: Record<string, string>) => string;

/** Default landing page for the in-panel 🌐 web viewer. */
export const DEFAULT_WEBVIEWER_URL = 'https://www.bing.com/';

/**
 * 📄 Pick a local Office/PDF/text document and open it with the system's
 * default app (the same bridge the host settings use: selectFile + openPath).
 * Returns an error string for the caller to toast, or '' on success/cancel.
 */
export async function openLocalDocument(t: Translate): Promise<string> {
  const bridge = (window as unknown as {
    netcatty?: {
      selectFile?: (title: string, defaultPath?: string, filters?: Array<{ name: string; extensions: string[] }>) => Promise<string | null>;
      openPath?: (path: string) => Promise<string>;
    };
  }).netcatty;
  if (!bridge?.selectFile || !bridge?.openPath) return t('aiWorkbench.docOpenUnavailable');
  try {
    const filePath = await bridge.selectFile(
      t('aiWorkbench.openDoc'),
      undefined,
      [{ name: t('aiWorkbench.docFilter'), extensions: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'wps', 'et', 'dps', 'csv', 'md', 'txt'] }],
    );
    if (!filePath) return ''; // user cancelled
    // preload resolves to { success, error } from netcatty:openPath.
    const result = await bridge.openPath(filePath);
    return result?.error ? t('aiWorkbench.docOpenFailed', { error: result.error }) : '';
  } catch (err) {
    return t('aiWorkbench.docOpenFailed', { error: String(err) });
  }
}
