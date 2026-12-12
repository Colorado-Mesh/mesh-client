import type { MeshProtocol } from '@/shared/meshProtocol';

/**
 * Lets deep components open the Troubleshoot overlay without prop drilling
 * (same pattern as `openSettingRequest`).
 */
const OPEN_TROUBLESHOOT_REQUEST_EVENT = 'mesh-client:openTroubleshoot';

export type TroubleshootTab = 'now' | 'browse' | 'ai' | 'guide';

export interface OpenTroubleshootRequest {
  topicId?: string;
  tab?: TroubleshootTab;
  protocol?: MeshProtocol;
}

export function requestOpenTroubleshoot(request: OpenTroubleshootRequest = {}): void {
  window.dispatchEvent(
    new CustomEvent<OpenTroubleshootRequest>(OPEN_TROUBLESHOOT_REQUEST_EVENT, {
      detail: request,
    }),
  );
}

export function subscribeOpenTroubleshootRequests(
  listener: (request: OpenTroubleshootRequest) => void,
): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<OpenTroubleshootRequest | undefined>).detail;
    listener(detail ?? {});
  };
  window.addEventListener(OPEN_TROUBLESHOOT_REQUEST_EVENT, handler);
  return () => {
    window.removeEventListener(OPEN_TROUBLESHOOT_REQUEST_EVENT, handler);
  };
}
