import { describe, expect, it } from 'vitest';

import { loadRuntimeSource } from '../lib/sourceContractTestHelpers';

describe('MeshCore backup import pins the radio it started on', () => {
  const source = loadRuntimeSource('useMeshcoreRuntime.ts');

  it('stops add, remove, and the stored clear when the connection or identity moved', () => {
    const bridge = source.slice(source.indexOf('const meshcoreBackupImportPinRef'));
    const importAt = bridge.indexOf('const importDeviceBackup');
    expect(importAt).toBeGreaterThan(0);
    const hooks = bridge.slice(0, importAt);
    expect(bridge).toContain('meshcoreBackupImportPinRef.current = {');
    expect(bridge).toContain('conn: connRef.current');
    expect(bridge).toContain('identityId: meshcoreIdentityIdRef.current');
    expect(bridge).toContain('nodeId: myNodeNumRef.current');
    const stops = hooks.split('Mesh profile changed during backup import').length - 1;
    expect(stops).toBe(3);
    expect(hooks).toContain('connRef.current !== pin.conn');
    expect(hooks).toContain('meshcoreIdentityIdRef.current !== pin.identityId');
    expect(hooks).toContain('pin ? pin.nodeId : myNodeNumRef.current');
    expect(hooks).toContain('const liveConn = pin?.conn ?? connRef.current');
  });
});
