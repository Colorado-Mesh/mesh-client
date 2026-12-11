import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { app, ipcMain } from 'electron';

import { type GeoLocatedPlace, parseGeoResolvePlaceRequest } from '../../shared/geoPlace';
import { PlaceCache } from '../geo/placeCache';
import { PlaceResolver } from '../geo/resolvePlace';
import { sanitizeLogMessage } from '../log-service';

function gazetteerPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'geo', 'cities15000.tsv')
    : path.join(app.getAppPath(), 'resources', 'geo', 'cities15000.tsv');
}

let resolver: PlaceResolver | null = null;

function getResolver(): PlaceResolver {
  resolver ??= new PlaceResolver({
    gazetteerPath: gazetteerPath(),
    cache: PlaceCache.inDirectory(app.getPath('userData')),
  });
  return resolver;
}

function nearestPlace(lat: number, lon: number): GeoLocatedPlace | null {
  const nearest = getResolver().nearest(lat, lon);
  if (!nearest) return null;
  return {
    label: nearest.label,
    name: nearest.name,
    kind: 'nearby',
    source: 'gazetteer',
    lat: nearest.lat,
    lon: nearest.lon,
    distanceKm: nearest.distanceKm,
  };
}

async function registerBoundaryIpc(deps: GeoIpcDeps): Promise<void> {
  try {
    const mod =
      // fallow-ignore-next-line test-only-branch -- mirrors the index/beacon lazy-load pattern
      (
        process.env.VITEST
          ? await import('./geo-boundary-handlers')
          : await import(pathToFileURL(path.join(__dirname, 'geo-boundary-handlers.js')).href)
      ) as {
        registerGeoBoundaryIpcHandlers: (deps: {
          ipcMain: typeof ipcMain;
          assertIpcSender: (event: IpcMainInvokeEvent | IpcMainEvent, channel: string) => void;
          boundaryDir: string;
          nearest: (lat: number, lon: number) => GeoLocatedPlace | null;
        }) => void;
      };
    mod.registerGeoBoundaryIpcHandlers({
      ipcMain,
      assertIpcSender: deps.assertIpcSender,
      boundaryDir: path.join(app.getPath('userData'), 'geo', 'boundaries'),
      nearest: nearestPlace,
    });
  } catch (err: unknown) {
    console.error(
      'mcL1609 [main] boundary-pack IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

/** Register place-lookup IPC handlers (`geo:*`). */
export interface GeoIpcDeps {
  assertIpcSender: (event: IpcMainInvokeEvent | IpcMainEvent, channel: string) => void;
}

export function registerGeoIpcHandlers(deps: GeoIpcDeps): void {
  const { assertIpcSender } = deps;
  ipcMain.handle('geo:resolvePlace', async (event, raw: unknown) => {
    assertIpcSender(event, 'geo:resolvePlace');
    const request = parseGeoResolvePlaceRequest(raw);
    if (!request) return null;
    try {
      return await getResolver().resolve(request);
    } catch (err) {
      console.warn(
        'mcL0157 [geo] resolvePlace failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  });
  void registerBoundaryIpc(deps);
}
