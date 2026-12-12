# Offline maps (`mesh-tiles:` + tile cache)

Developer reference for wilderness / no-WAN basemap caching. Human QA: [troubleshooting.md — Map tab without internet](../troubleshooting.md#map-tab-without-internet-offline--no-wan).

## Layout

| Piece                           | Path                                                               |
| ------------------------------- | ------------------------------------------------------------------ |
| Privileged protocol             | `src/main/offline-maps/protocol.ts` (`mesh-tiles:`)                |
| Disk cache + manifest           | `src/main/offline-maps/tile-cache.ts` under userData `tile-cache/` |
| Region downloader               | `src/main/offline-maps/downloader.ts`                              |
| IPC                             | `src/main/ipc/offline-maps-handlers.ts`                            |
| Caps / tile math                | `src/shared/offlineMaps/tileMath.ts`                               |
| Basemap allowlist + remote URLs | `src/shared/offlineMaps/basemapRegistry.ts`                        |
| Layers UI                       | `src/renderer/components/map/OfflineMapsSection.tsx`               |
| Leaflet URL templates           | `src/renderer/lib/mapBasemapUtils.ts` → `MESH_TILES_URL_TEMPLATES` |
| Elevation / LOS profile         | `src/main/elevation/` + `src/main/ipc/elevation-handlers.ts`       |
| Elevation cache (samples + HGT) | `userData/elevation-cache/`                                        |

## Terrain elevation (LOS profile)

- **Online samples:** `elevation:sampleProfile` batches Open-Meteo `/v1/elevation` (same allowlisted host as weather) and caches rounded lat/lon points in `elevation-cache/samples.json`.
- **Offline DEM:** Layers → Offline maps → **Offline elevation (DEM)** downloads Mapzen/AWS skadi SRTM1 `.hgt.gz` tiles for the current viewport into `elevation-cache/hgt/`. Profiles prefer HGT, then sample cache, then network.
- **UI:** `TerrainProfileControl` / `TerrainProfileOverlay` on `MeshMapShell` (all protocols). Fresnel math lives in `src/shared/elevation/profileMath.ts`.

## Behavior invariants

- **Cache-on-view:** online `mesh-tiles:` misses fetch OSM/USGS with timeout, then `putCachedTile`. Offline miss → 404 (blank tile).
- **Region download:** USGS Topo for built-ins; OpenStreetMap standard tiles and community styles (OpenTopoMap, HOT, CyclOSM, ÖPNVKarte) prohibit or discourage bulk download and prefetch, so `osm`, `dark`, `opentopo`, `hot`, `cyclosm`, and `oepnv` disable download/auto-cache controls and the main-process downloader rejects requests before starting a job. **Custom XYZ** may opt in only when the persisted source has `allowOfflineDownload === true` (explicit UI attestation). MBTiles/PMTiles are packages (not bulk-fetched). For permitted sources: estimate → confirm → job with concurrency; pauses when `net.isOnline()` is false; resumes after ~60s stable online. Cancel combines job abort with per-tile fetch timeout (`AbortSignal.any`). The renderer never supplies a host — only a `MapSourceId`; main resolves the stored XYZ template.
- **Basemaps (built-in):** allowlist is `osm`, `dark`, `usgs-topo`, `opentopo`, `hot`, `cyclosm`, `oepnv` (`OFFLINE_MAP_BASEMAP_IDS`); unknown built-in ids are rejected by the protocol, cache, and IPC. Attribution strings live in `BASEMAP_ATTRIBUTIONS`. **Custom map sources** (user-confirmed XYZ templates and imported MBTiles/PMTiles) are a separate `MapSourceId` path — see [Custom sources](#custom-sources) below.
- **USGS topo:** remote is the National Map ArcGIS `USGSTopo/MapServer/tile/{z}/{y}/{x}` (row before column — `buildRemoteTileUrl` swaps; `mesh-tiles:` URLs stay `{z}/{x}/{y}`). US coverage only; cached tiles stop at z16 (`USGS_TOPO_MAX_NATIVE_ZOOM` → Leaflet `maxNativeZoom`), so region downloads above z16 count as failed tiles. Tiles are JPEG stored under a `.png` cache filename (Chromium sniffs image bytes). No retina variant.
- **Community OSM styles:** `opentopo` → OpenTopoMap (`{a|b|c}.tile.opentopomap.org`, `OPENTOPO_MAX_NATIVE_ZOOM = 17`); `hot` → OSM France (`{a|b|c}.tile.openstreetmap.fr/hot`); `cyclosm` → CyclOSM (`{a|b|c}.tile-cyclosm.openstreetmap.fr/cyclosm`); `oepnv` → MeMO Maps (`tile.memomaps.de/tilegen`). Subdomain rotation uses `tileSubdomain(x, y)`. All four are view-cache only (no region download / auto-cache).
- **Dark OpenStreetMap:** `dark` uses the canonical `https://tile.openstreetmap.org/{z}/{x}/{y}.png` raster source with a tile-only CSS filter (`mesh-basemap-dark`). Labels stay in the raster tiles; markers, trails, attribution, and controls are not filtered. No API key or extra map engine is needed. Normal viewport caching is retained. See the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
- **Source changes:** the dark URL includes `?source=osm-v1` to bypass Chromium's old CARTO image cache. Dark disk tiles live under `dark/osm-v1/`, so cached CARTO key-error images cannot be reused. Existing files and saved-region metadata are retained and remain subject to the normal cache limit. Existing dark regions need to be viewed online to fill the replacement source.
- **Retina:** current sources have no `@2x` variant. Legacy retina URLs remain parseable, but new UI requests use standard tiles.
- **Caps:** single-job estimate must stay ≤ `OFFLINE_MAP_MAX_ESTIMATE_BYTES` (= 50% of `TILE_CACHE_MAX_BYTES`, ~1 GiB LRU) and ≤ `OFFLINE_MAP_MAX_TILES` so a completed region is not immediately LRU-evicted.
- **Manifest:** atomic write (temp + rename); serialized `mutateManifest`; in-memory byte/source counts (single-flight `ensureStats`); full tree scan only when over budget for eviction (shared in-flight pass down to ~90% low-water); debounced source-stat persist.
- **IPC validation:** finite lat/lon (lat ∈ [-90,90], \|lon\| ≤ 360), finite zooms; reject inverted north/south.

## Custom sources

User-confirmed XYZ tile servers and imported MBTiles packages. Operator guide: [Maps — Custom map sources](../maps.md#custom-map-sources).

| Piece                        | Path                                                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared validation + caps     | `src/shared/offlineMaps/customMapSources.ts` (`CUSTOM_MAP_SOURCES_MAX = 16`, `CUSTOM_SOURCE_CACHE_MAX_BYTES` 256 MiB/XYZ, `MBTILES_MAX_BYTES` 2 GiB, `CUSTOM_TILE_MAX_BYTES` 2 MiB) |
| Main allowlist / persistence | `src/main/offline-maps/custom-sources.ts`, `custom-sources-service.ts`                                                                                                              |
| MBTiles reader               | `src/main/offline-maps/mbtiles.ts`                                                                                                                                                  |
| Protocol fetch               | `src/main/offline-maps/protocol.ts` (`buildCustomRemoteTileUrl`; host is source id only)                                                                                            |
| IPC                          | `src/main/ipc/offline-maps-handlers.ts`                                                                                                                                             |
| UI                           | `src/renderer/components/map/CustomMapSourcesSection.tsx` (under Offline maps)                                                                                                      |

**Security model:** the renderer never supplies a remote host. XYZ templates are validated once (`validateXyzTemplate`: HTTPS, public hostname, no credentials, no OSM host), persisted only after `confirmed: true`, and only `{z}/{x}/{y}` are substituted at fetch time. Public `CustomMapSourceInfo` may include the confirmed host for XYZ, never the full template.

**Behaviour:** custom XYZ caches viewed tiles by default. Region download / auto-cache require `allowOfflineDownload` on the persisted XYZ record (set only after a separate “I confirm I have permission to cache these tiles” control). The downloader substitutes `{z}/{x}/{y}` into the main-process template (`buildCustomRemoteTileUrl`); it never accepts a renderer-supplied host. MBTiles/PMTiles packages are imported or referenced and served offline worldwide. Per-source cache budget and global source count are enforced in main. Tests: `customMapSources.test.ts`, `custom-sources*.test.ts`, `downloader.test.ts`, `offlineMapsDownloadHost.contract.test.ts`, related protocol/cache tests.

## LoRa weather forecasts

Forecast circles are a separate map layer (`WeatherForecastLayer`), drawn on every map. They are not part of the tile cache. Marked Meshtastic and MeshCore weather bots are parsed in the renderer; place names are resolved with the bundled gazetteer and, when that misses, Open-Meteo. Each forecast stays for 12 hours from local receive time (`WEATHER_FORECAST_MAX_AGE_MS`), then drops off.

## Update footer (related)

Quiet offline update checks live in `src/main/updater.ts` + App subscriptions. Network-class failures use `isNetworkClassFailure` (walks nested `cause` / `code`). UI keeps **ready** (update already downloaded) when going offline; otherwise shows muted offline. Main `update:offline` while `navigator.onLine` still schedules the 60s online-recovery check.

## PMTiles reader

`src/main/offline-maps/pmtiles-service.ts` is a **sibling main entry** (`pmtiles-service.js`) because `index.js` has almost no bundle headroom. It uses the `pmtiles` package (BSD-3) with a Node file `Source` and zlib decompression (gzip/brotli/zstd when available). Archives are referenced in place; the store keeps the absolute path in the main process only. Reads are bounded (16 MiB per range, 64 MiB decompressed, 2 MiB per tile); removal never deletes the user's archive.

## Place-boundary packs (world-wide)

`src/main/geo/boundary-service.ts` is the sibling `geo-boundary-service.js` (SQLite + WKB + point-in-polygon). Pack schema:

- `metadata(key, value)`: `format=1`, `name`, `country`, `region`, `admin2_label`, `admin_level`, `dataset`, `dataset_year`, `license`, `attribution`, `feature_count`, `priority`
- `places(id, kind, name, admin1, admin2, country)` with `kind` in `place|cdp|admin2|admin1`
- `shapes(place_id, minx, miny, maxx, maxy, wkb)` with a bbox index

Lookup prefers `place`/`cdp` over admin2 and resolves overlapping packs by priority. `geo:locatePoint` returns a boundary hit or falls back to the bundled GeoNames nearest-place lookup. The generic builder is `scripts/build/make_place_boundaries.py`; OSM packs (Geofabrik extract → `osmium tags-filter boundary=administrative` → GeoJSON → builder) are ODbL derivative databases: attribute “© OpenStreetMap contributors”, keep them out of the GPL source tree/installer, and do not merge them with public-domain sources. National recipes (TIGER, StatCan, ONS, GISCO LAU, LINZ, state portals) stay separate so their licences remain clear.

**Dateline limit:** the builder does not split polygons that cross the antimeridian. Split source extracts at 180° before building (or use a source that already does); a shape whose longitude span exceeds 180° is not a reliable boundary and should be avoided.
