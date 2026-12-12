import { pushAppToast } from '@/renderer/components/Toast';

/** Error toast that attaches a Troubleshoot secondary action for a known help topic. */
export function pushHelpAwareErrorToast(
  message: string,
  helpTopicId: string,
  duration = 6000,
): void {
  pushAppToast(message, 'error', duration, { helpTopicId });
}
