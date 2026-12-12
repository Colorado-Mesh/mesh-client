import { pushAppToast } from '@/renderer/components/Toast';
import type { MeshProtocol } from '@/shared/meshProtocol';

/** Error toast that attaches a Troubleshoot secondary action for a known help topic. */
export function pushHelpAwareErrorToast(
  message: string,
  helpTopicId: string,
  duration = 6000,
  protocol?: MeshProtocol,
): void {
  pushAppToast(message, 'error', duration, { helpTopicId, protocol });
}
