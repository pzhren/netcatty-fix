import { AIMonitorPageMount, AiWorkbenchPageMount, LogViewWrapper, SftpViewMount, TerminalLayerMount, VaultViewContainer, WebChatPageMount } from '../AppMounts';

/** Lazy mount wrappers — stable module identity for the app lifetime. */
export const APP_MOUNTS_DOMAIN = Object.freeze({
  VaultViewContainer,
  AIMonitorPageMount,
  AiWorkbenchPageMount,
  WebChatPageMount,
  SftpViewMount,
  TerminalLayerMount,
  LogViewWrapper,
});
