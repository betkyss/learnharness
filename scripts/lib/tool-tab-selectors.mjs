export const panelHeader = '[data-right-panel-header]';
export const sideChatOpen = '[aria-label="Open Side Chat"]';
export const sideChatTab = `${panelHeader} [role="tab"][title="Side Chat"]`;
// The shared header may still use the legacy accessible name for the native X.
export const sideChatClose = `${panelHeader} [data-right-panel-tab-close]:is([aria-label="Close Side Chat"], [aria-label="Close side conversation"])`;
export const sideChatPanel = '[data-right-panel] [data-testid="side-thread-panel"]';
export const sideChatSheet = '[data-testid="side-thread-sheet-backdrop"]';
export const planCover = '[data-session-surface-mounts] [data-testid="plan-popup"]';
export const planCoverClose = `${planCover} [data-testid="plan-popup-close"]`;
