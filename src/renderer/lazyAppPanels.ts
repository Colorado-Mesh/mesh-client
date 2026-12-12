import { lazy } from 'react';

export const ConnectionPanel = lazy(() => import('./components/ConnectionPanel'));
export const ChatSurface = lazy(() => import('./components/ChatSurface'));
export const NodeListPanel = lazy(() => import('./components/NodeListPanel'));
export const LogPanel = lazy(() => import('./components/LogPanel'));
export const TroubleshootOverlay = lazy(() => import('./components/TroubleshootOverlay'));
