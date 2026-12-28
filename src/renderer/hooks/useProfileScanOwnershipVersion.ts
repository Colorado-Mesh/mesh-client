import { useSyncExternalStore } from 'react';

import {
  getProfileScanOwnershipVersion,
  subscribeProfileScanOwnership,
} from '@/renderer/lib/radioProfileScan/scanOwnership';

export function useProfileScanOwnershipVersion(): number {
  return useSyncExternalStore(
    subscribeProfileScanOwnership,
    getProfileScanOwnershipVersion,
    getProfileScanOwnershipVersion,
  );
}
