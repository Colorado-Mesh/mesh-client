// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { extractBalancedBlock, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

function refreshBody(source: string, declaration: string): string {
  const start = source.indexOf(declaration);
  expect(start).toBeGreaterThan(-1);
  return extractBalancedBlock(source, source.indexOf('{', source.indexOf('=>', start)));
}

describe.each([
  ['useMeshtasticRuntime.ts', 'const refreshOurPosition = useCallback', 'meshtastic'],
  ['useMeshcoreRuntime.ts', 'const refreshOurPositionNoop = useCallback', 'meshcore'],
  ['useMeshcomRuntime.ts', 'const refreshOurPosition = useCallback', 'meshcom'],
])('%s our-position resolve', (file, declaration, protocol) => {
  const body = refreshBody(loadRuntimeSource(file), declaration);

  it('skips host geolocation unless this protocol is the stored one', () => {
    expect(body).toContain(`if (getStoredMeshProtocol() !== '${protocol}')`);
  });

  it('never reads the self node row as device GPS', () => {
    expect(body).not.toMatch(/myNode\?\.latitude/);
    expect(body).not.toMatch(/myNode\?\.longitude/);
  });

  it('never writes city-level IP/browser fixes into the self node', () => {
    expect(body).toMatch(/if \(pos && !isLowAccuracyPosition\(pos\.source\)\)/);
  });

  it('publishes the trust-aware reference for diagnostics', () => {
    expect(body).toContain('publishOurPositionReference(pos)');
    expect(body).not.toContain('setOurPositionSource');
  });

  it('suppresses radioSelf only when preferOverDevice is set', () => {
    expect(body).toContain('shouldPreferStaticOverDeviceGps()');
    expect(body).not.toMatch(/storedStatic != null \? null : readRadioSelfPosition/);
  });
});

describe('useMeshtasticRuntime radio self position', () => {
  it('feeds only this session radio fix to the resolver', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshtasticRuntime.ts'),
      'const refreshOurPosition = useCallback',
    );
    expect(body).toContain("readRadioSelfPosition('meshtastic')");
  });

  it('applies a radio or static fix without host lookup while another protocol is selected', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshtasticRuntime.ts'),
      'const refreshOurPosition = useCallback',
    );
    const background = body.slice(
      body.indexOf("if (getStoredMeshProtocol() !== 'meshtastic')"),
      body.indexOf('setGpsLoading(true)'),
    );
    expect(
      body.indexOf('const generation = ++refreshOurPositionGenerationRef.current'),
    ).toBeLessThan(body.indexOf("if (getStoredMeshProtocol() !== 'meshtastic')"));
    expect(background).toContain("readRadioSelfPosition('meshtastic')");
    expect(background).toContain('setOurPosition(pos)');
    expect(background).toContain('setOurPosition(null)');
    expect(background).toContain('generation !== refreshOurPositionGenerationRef.current');
    expect(background).not.toContain('getGpsFix');
    expect(background).not.toContain('setPosition');
  });

  it('drops superseded refresh commits after await', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshtasticRuntime.ts'),
      'const refreshOurPosition = useCallback',
    );
    expect(body).toContain('refreshOurPositionGenerationRef');
    expect(body).toMatch(
      /await resolveOurPosition\([\s\S]*?generation !== refreshOurPositionGenerationRef\.current/,
    );
    expect(body).toMatch(
      /generation !== refreshOurPositionGenerationRef\.current[\s\S]*?return null/,
    );
  });
});

describe('useMeshcoreRuntime radio self position', () => {
  it('feeds only this session radio fix to the resolver', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshcoreRuntime.ts'),
      'const refreshOurPositionNoop = useCallback',
    );
    expect(body).toContain("readRadioSelfPosition('meshcore')");
  });

  it('drops superseded refresh commits after await', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshcoreRuntime.ts'),
      'const refreshOurPositionNoop = useCallback',
    );
    expect(body).toContain('refreshOurPositionGenerationRef');
    expect(body).toMatch(
      /await resolveOurPosition\([\s\S]*?generation !== refreshOurPositionGenerationRef\.current/,
    );
    expect(body).toMatch(
      /generation !== refreshOurPositionGenerationRef\.current[\s\S]*?return null/,
    );
  });

  it('records self-info advert as advert origin when no live fix exists yet', () => {
    const source = loadRuntimeSource('useMeshcoreRuntime.ts');
    expect(source).toContain("recordRadioSelfPosition('meshcore'");
    const applySelfIdx = source.indexOf('function applyMeshcoreSelfNodeToMap');
    expect(applySelfIdx).toBeGreaterThan(-1);
    const applySelfBlock = source.slice(applySelfIdx, applySelfIdx + 1200);
    expect(applySelfBlock).toContain('meshcoreScaledAdvLatLonToDeg');
    expect(applySelfBlock).toContain(
      "recordRadioSelfPosition('meshcore', adv.lat, adv.lon, null, 'advert')",
    );
    expect(applySelfBlock).toContain("readRadioSelfPosition('meshcore') == null");
    expect(source).toMatch(/applyMeshcoreTelemetryLpp[\s\S]*?recordRadioSelfPosition\('meshcore'/);
  });

  it('records a position just written with setAdvertLatLong as advert origin', () => {
    const source = loadRuntimeSource('useMeshcoreRuntime.ts');
    const start = source.indexOf('const sendPositionToDeviceMeshCore = useCallback');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, start + 2400);
    const writeAt = block.indexOf('setAdvertLatLong');
    const recordAt = block.indexOf("recordRadioSelfPosition('meshcore'");
    expect(writeAt).toBeGreaterThan(-1);
    expect(recordAt).toBeGreaterThan(writeAt);
    expect(block.slice(recordAt, recordAt + 80)).toContain("'advert'");
    expect(block).toContain('meshcoreSetupGenerationRef.current');
    expect(block).toContain("clearRadioSelfPosition('meshcore')");
  });

  it('passes only live radio fixes as device GPS and advert coords as the static-below fallback', () => {
    const source = loadRuntimeSource('useMeshcoreRuntime.ts');
    const body = refreshBody(source, 'const refreshOurPositionNoop = useCallback');
    expect(body).toContain("radioSelf?.origin === 'live'");
    expect(body).toContain("radioSelf?.origin === 'advert'");
    expect(body).toContain('advertRadio?.lat');
    expect(body).toContain('advertRadio?.lon');
  });
});

describe('useMeshcomRuntime radio self position', () => {
  it('feeds only this session radio fix to the resolver', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshcomRuntime.ts'),
      'const refreshOurPosition = useCallback',
    );
    expect(body).toContain("readRadioSelfPosition('meshcom')");
  });

  it('drops superseded refresh commits after await', () => {
    const body = refreshBody(
      loadRuntimeSource('useMeshcomRuntime.ts'),
      'const refreshOurPosition = useCallback',
    );
    expect(body).toContain('refreshOurPositionGenerationRef');
    expect(body).toMatch(
      /await resolveOurPosition\([\s\S]*?generation !== refreshOurPositionGenerationRef\.current/,
    );
    expect(body).toMatch(
      /generation !== refreshOurPositionGenerationRef\.current[\s\S]*?return null/,
    );
  });
});
