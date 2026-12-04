import { describe, expect, it } from 'vitest';

import { loadRuntimeSource } from '../lib/sourceContractTestHelpers';

describe('Meshtastic device backup stays on the local radio', () => {
  const source = loadRuntimeSource('useMeshtasticRuntime.ts');

  it('backup apply ignores the remote-admin configure target', () => {
    const bridge = source.slice(source.indexOf('const meshtasticDeviceBackupBridge'));
    expect(bridge).toContain('applyChannelSet(parsed, { ...options, localOnly: true })');
    expect(bridge).toContain('setOwner(owner, true)');
    expect(source).toContain('const dest = localOnly ? null : configureTargetNodeNumRef.current');
  });
});
