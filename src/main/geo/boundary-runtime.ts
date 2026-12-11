import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { BoundaryPackInfo, BoundaryPackInspection, GeoLocatedPlace } from '@/shared/geoPlace';

import type * as BoundaryServiceModule from './boundary-service';

export type { BoundaryPackInspection };

type BoundaryService = typeof BoundaryServiceModule;

let modulePromise: Promise<BoundaryService> | null = null;
let configuredDir: string | null = null;

/** Load the boundary-pack reader lazily (sibling `geo-boundary-service.js` in production). */
function loadService(): Promise<BoundaryService> {
  modulePromise ??=
    // fallow-ignore-next-line test-only-branch -- mirrors the index/beacon lazy-load pattern
    (
      process.env.VITEST
        ? import('./boundary-service')
        : import(pathToFileURL(path.join(__dirname, 'geo-boundary-service.js')).href)
    ) as Promise<BoundaryService>;
  return modulePromise;
}

async function service(dir: string): Promise<BoundaryService> {
  const mod = await loadService();
  if (!configuredDir) {
    mod.configureBoundaryPacks(dir);
    configuredDir = dir;
  }
  return mod;
}

export async function inspectBoundaryPack(
  dir: string,
  filePath: string,
): Promise<BoundaryPackInspection> {
  return (await service(dir)).inspectBoundaryPack(filePath);
}

export async function installBoundaryPack(
  dir: string,
  sourcePath: string,
  expectedSha256?: string,
): Promise<BoundaryPackInfo> {
  return (await service(dir)).installBoundaryPack(sourcePath, expectedSha256);
}

/** SHA-256 of the previewed file, used to bind confirmation to those bytes. */
export async function sha256BoundaryPackFile(filePath: string): Promise<string> {
  const mod = await loadService();
  return mod.sha256File(filePath);
}

export async function listBoundaryPacks(dir: string): Promise<BoundaryPackInfo[]> {
  return (await service(dir)).listBoundaryPacks();
}

export async function removeBoundaryPack(dir: string, id: string): Promise<boolean> {
  return (await service(dir)).removeBoundaryPack(id);
}

export async function locatePoint(
  dir: string,
  lat: number,
  lon: number,
): Promise<GeoLocatedPlace | null> {
  return (await service(dir)).locatePoint(lat, lon);
}

export async function disposeBoundaryPacks(): Promise<void> {
  if (!modulePromise) return;
  (await modulePromise).disposeBoundaryPacks();
}
