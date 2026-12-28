import { describe, expect, it } from 'vitest';

import {
  isProfileScanOwned,
  isRadioWriteExclusive,
  releaseProfileScan,
  runExclusiveRadioWrite,
  tryAcquireProfileScan,
} from './scanOwnership';

describe('profile scan ownership', () => {
  it('cancels active scans and blocks new scans during an exclusive radio write', async () => {
    const abort = new AbortController();
    expect(tryAcquireProfileScan('meshcore:radio-a', abort)).toBe(true);
    expect(isProfileScanOwned('meshcore:radio-a')).toBe(true);

    let writeStarted = false;
    const writePromise = runExclusiveRadioWrite('meshcore:', async () => {
      writeStarted = true;
      expect(isRadioWriteExclusive('meshcore:')).toBe(true);
      expect(tryAcquireProfileScan('meshcore:radio-b', new AbortController())).toBe(false);
      expect(tryAcquireProfileScan('reticulum:rnode', new AbortController())).toBe(true);
      await Promise.resolve();
    });

    expect(abort.signal.aborted).toBe(true);
    expect(isRadioWriteExclusive('meshcore:')).toBe(true);
    expect(tryAcquireProfileScan('meshcore:radio-b', new AbortController())).toBe(false);
    expect(writeStarted).toBe(false);

    releaseProfileScan('meshcore:radio-a', abort);
    await writePromise;
    expect(writeStarted).toBe(true);
    expect(isRadioWriteExclusive('meshcore:')).toBe(false);
    expect(tryAcquireProfileScan('meshcore:radio-b', new AbortController())).toBe(true);
  });
});
