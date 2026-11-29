import type { SupportBundleMode } from '@/shared/support-bundle.types';

import { sampleCoiMemoryNow } from './coiMemorySampler';
import { buildDebugSnapshotAsync, serializeDebugSnapshotForExport } from './debugSnapshot';

export async function exportSupportBundleToDisk(mode: SupportBundleMode): Promise<string | null> {
  await sampleCoiMemoryNow();
  const json = serializeDebugSnapshotForExport(await buildDebugSnapshotAsync());
  return window.electronAPI.support.exportBundle(mode, json);
}
