// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Region downloads must never accept a renderer-supplied host or URL template.
 * The renderer may only send a source id; main resolves the persisted XYZ template.
 */
describe('offline maps download host contract', () => {
  const offlineSection = fs.readFileSync(
    path.join(__dirname, '../renderer/components/map/OfflineMapsSection.tsx'),
    'utf8',
  );
  const customSection = fs.readFileSync(
    path.join(__dirname, '../renderer/components/map/CustomMapSourcesSection.tsx'),
    'utf8',
  );
  const handlers = fs.readFileSync(
    path.join(__dirname, '../main/ipc/offline-maps-handlers.ts'),
    'utf8',
  );
  const downloader = fs.readFileSync(
    path.join(__dirname, '../main/offline-maps/downloader.ts'),
    'utf8',
  );

  it('renderer download/estimate calls pass basemapId only (no host/urlTemplate)', () => {
    expect(offlineSection).toMatch(/offlineMaps\.estimate\(\{/);
    expect(offlineSection).toMatch(/offlineMaps\.download\(\{/);
    expect(offlineSection).not.toMatch(/host\s*:/);
    expect(offlineSection).not.toMatch(/urlTemplate\s*:/);
  });

  it('renderer never invents a separate host field when adding XYZ (template only)', () => {
    expect(customSection).toMatch(/custom\.addXyz\(\{/);
    // addXyz may include urlTemplate; must not pass a derived host for main to trust.
    const addXyzBlock = customSection.slice(
      customSection.indexOf('custom.addXyz({'),
      customSection.indexOf('});', customSection.indexOf('custom.addXyz({')) + 3,
    );
    expect(addXyzBlock).toMatch(/urlTemplate/);
    expect(addXyzBlock).not.toMatch(/\bhost\s*:/);
  });

  it('IPC download parse accepts MapSourceId and resolves custom templates in main', () => {
    expect(handlers).toMatch(/isMapSourceId\(o\.basemapId\)/);
    expect(handlers).toMatch(/getCustomXyzSource/);
    expect(handlers).toMatch(/urlTemplate: record\.urlTemplate/);
    expect(downloader).toMatch(/buildCustomRemoteTileUrl/);
    expect(downloader).toMatch(/validateXyzTemplate/);
  });
});
