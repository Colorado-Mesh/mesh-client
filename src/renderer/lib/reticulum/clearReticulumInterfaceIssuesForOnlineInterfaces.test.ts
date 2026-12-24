// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

import { clearReticulumInterfaceIssuesForOnlineInterfaces } from './clearReticulumInterfaceIssuesForOnlineInterfaces';

describe('clearReticulumInterfaceIssuesForOnlineInterfaces', () => {
  beforeEach(() => {
    window.electronAPI = createElectronAPIMock();
  });

  it('no-ops for empty names', async () => {
    const spy = vi.mocked(window.electronAPI.reticulum.clearInterfaceIssuesForOnlineInterfaces);
    await clearReticulumInterfaceIssuesForOnlineInterfaces([], 1_000);
    await clearReticulumInterfaceIssuesForOnlineInterfaces(['  ', ''], 1_000);
    expect(spy).not.toHaveBeenCalled();
  });

  it('dedupes and invokes IPC with the observation timestamp', async () => {
    const spy = vi
      .mocked(window.electronAPI.reticulum.clearInterfaceIssuesForOnlineInterfaces)
      .mockResolvedValue({ running: true, port: 1, pid: 1 });
    await clearReticulumInterfaceIssuesForOnlineInterfaces(
      ['RNode 41F4', ' RNode 41F4 ', 'Other'],
      1_234,
    );
    expect(spy).toHaveBeenCalledWith(['RNode 41F4', 'Other'], 1_234);
  });
});
