/**
 * Source contracts: keep cross-protocol USB yield wired so MeshCore cannot hit
 * "port already open" when Meshtastic still holds the same Web Serial device.
 */
import { describe, expect, it } from 'vitest';

import { loadRendererLibSource, loadRuntimeSource } from './sourceContractTestHelpers';

const CONNECTION = loadRendererLibSource('connection.ts');
const MESHCORE_TRANSPORT = loadRendererLibSource('protocols/meshcore/MeshCoreTransport.ts');
const MESHCOM_TRANSPORT = loadRendererLibSource('protocols/meshcom/MeshComTransport.ts');
const SERIAL_PORT_CLAIM = loadRendererLibSource('serialPortClaim.ts');
const CONNECTION_PANEL = loadRendererLibSource('../components/ConnectionPanel.tsx');
const MESHTASTIC_RUNTIME = loadRuntimeSource('useMeshtasticRuntime.ts');
const MESHCORE_RUNTIME = loadRuntimeSource('useMeshcoreRuntime.ts');
const MESHCOM_RUNTIME = loadRuntimeSource('useMeshcomRuntime.ts');

function assertExclusiveClaimBeforeClose(source: string, label: string): void {
  const claimIdx = source.indexOf('withExclusiveSerialPortClaim(');
  const closeIdx = source.indexOf('closeSerialPortIfOpen(');
  expect(claimIdx, `${label}: missing withExclusiveSerialPortClaim`).toBeGreaterThan(-1);
  expect(closeIdx, `${label}: missing closeSerialPortIfOpen`).toBeGreaterThan(-1);
  expect(claimIdx, `${label}: exclusive claim must wrap closeSerialPortIfOpen`).toBeLessThan(
    closeIdx,
  );
}

describe('cross-protocol serial claim contracts', () => {
  it('MeshCore connectSerial and reconnectMeshcoreSerial yield before close/open', () => {
    expect(MESHCORE_TRANSPORT).toMatch(
      /async function connectSerial[\s\S]*?withExclusiveSerialPortClaim\(\s*'meshcore'/,
    );
    expect(MESHCORE_TRANSPORT).toMatch(
      /export async function reconnectMeshcoreSerial[\s\S]*?withExclusiveSerialPortClaim\(\s*'meshcore'/,
    );
    const connectSerial = MESHCORE_TRANSPORT.slice(
      MESHCORE_TRANSPORT.indexOf('async function connectSerial'),
      MESHCORE_TRANSPORT.indexOf('export async function reconnectMeshcoreSerial'),
    );
    assertExclusiveClaimBeforeClose(connectSerial, 'connectSerial');
    const reconnect = MESHCORE_TRANSPORT.slice(
      MESHCORE_TRANSPORT.indexOf('export async function reconnectMeshcoreSerial'),
      MESHCORE_TRANSPORT.indexOf('// ─── BLE'),
    );
    assertExclusiveClaimBeforeClose(reconnect, 'reconnectMeshcoreSerial');
  });

  it('Meshtastic createConnection serial and reconnectSerial yield before open', () => {
    expect(CONNECTION).toMatch(
      /serialApi\.requestPort = async[\s\S]*?beginExclusiveSerialClaim\('meshtastic'/,
    );
    expect(CONNECTION).toMatch(
      /serialApi\.requestPort = async[\s\S]*?releaseConflictingSerialSessionsUnlocked\('meshtastic'/,
    );
    expect(CONNECTION).toMatch(
      /export async function reconnectSerial[\s\S]*?withExclusiveSerialPortClaim\(\s*'meshtastic'/,
    );
    const reconnectStart = CONNECTION.indexOf('export async function reconnectSerial');
    const reconnect = CONNECTION.slice(
      reconnectStart,
      CONNECTION.indexOf('export async function safeDisconnect', reconnectStart),
    );
    assertExclusiveClaimBeforeClose(reconnect, 'reconnectSerial');
  });

  it('MeshCom serial connect yields before close/open', () => {
    expect(MESHCOM_TRANSPORT).toMatch(/await withExclusiveSerialPortClaim\(\s*'meshcom',\s*port/);
    const connectBody = MESHCOM_TRANSPORT.slice(
      MESHCOM_TRANSPORT.indexOf('async connect(): Promise<void>'),
      MESHCOM_TRANSPORT.indexOf('private async startReadLoop'),
    );
    assertExclusiveClaimBeforeClose(connectBody, 'MeshComTransport.connect');
  });

  it('ConnectionPanel serial Connect cancels all LoRa RF auto-connects', () => {
    expect(CONNECTION_PANEL).toContain('cancelAllLoraRfAutoConnect');
    expect(CONNECTION_PANEL).toMatch(/from ['"]@\/renderer\/lib\/serialPortClaim['"]/);
    expect(CONNECTION_PANEL).toMatch(
      /if \(selectedType === 'serial'\) \{\s*cancelAllLoraRfAutoConnect\(\);/,
    );
  });

  it('serialPortClaim yields LoRa holders and cancels their auto-connect', () => {
    expect(SERIAL_PORT_CLAIM).toContain('cancelProtocolRfAutoConnect');
    expect(SERIAL_PORT_CLAIM).toContain('abortProtocolRfAutoConnectSession');
    expect(SERIAL_PORT_CLAIM).toContain('isProtocolSerialRfAutoConnectInFlight');
    expect(SERIAL_PORT_CLAIM).toContain('withExclusiveSerialPortClaim');
    expect(SERIAL_PORT_CLAIM).toContain('beginExclusiveSerialClaim');
  });

  it('LoRa runtimes register releaseHold for cross-protocol yield', () => {
    expect(MESHTASTIC_RUNTIME).toMatch(
      /registerMeshtasticSerialDisconnectTarget\(\{[\s\S]*?releaseHold:/,
    );
    expect(MESHCORE_RUNTIME).toMatch(
      /registerMeshcoreSerialDisconnectTarget\(\{[\s\S]*?releaseHold:/,
    );
    expect(MESHCOM_RUNTIME).toMatch(
      /registerMeshcomSerialDisconnectTarget\(\{[\s\S]*?releaseHold:/,
    );
  });
});
