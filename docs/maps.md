# Maps and offline maps

The **Map** tab shows node positions, emergency incidents, weather forecasts, sensor values, and (on Reticulum) RMAP discovery interfaces on a shared basemap. This guide covers basemaps, overlays, custom tile sources, offline caching, your own position, SAR tools, and the protocol differences that matter on the map. For wilderness / no-WAN QA, see [Troubleshooting — Map tab without internet](troubleshooting.md#map-tab-without-internet-offline--no-wan). Developer tile-cache detail lives in [Offline maps](development/offline-maps.md).

---

## Basemaps

Open **Layers** on the Map tab and choose under **Basemap**:

| Label in the app          | Notes                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------- |
| **OpenStreetMap (light)** | Default. Viewed tiles are cached; OpenStreetMap does not allow bulk prefetch or region download.        |
| **Dark (OpenStreetMap)**  | Same OSM raster tiles with a local CSS filter — no API key. Same view-cache rules as the light basemap. |
| **OpenTopoMap (terrain)** | Global OSM-based topo with contours and hillshade. View-cache only; native zoom stops at 17.            |
| **Humanitarian (HOT)**    | High-contrast humanitarian style (OSM France). View-cache only.                                         |
| **CyclOSM**               | Paths and outdoor detail. View-cache only.                                                              |
| **ÖPNVKarte (transit)**   | Transit-focused style (MeMO Maps). View-cache only.                                                     |
| **USGS Topo (US only)**   | United States coverage from the National Map. Native zoom stops at 16 (Leaflet overzooms above that).   |

Basemap choice is remembered and shared across **Overview**, **Live traffic** (including its pop-out window), and **Reticulum**. Built-in remotes always go through the privileged `mesh-tiles:` protocol; the renderer never supplies a host for them.

**Auto day/night** (Layers → Basemap) keeps OSM tiles on the shared `osm` view-cache and toggles dark CSS styling by local clock (day ≈ 07:00–19:00). It does **not** flip the stored basemap id between `osm` and `dark` (those ids use separate cache paths). Choosing a non-OSM basemap turns auto off.

---

## Layers and overlays

Under **Overlays** you can toggle:

- **Node markers** — heard nodes with coordinates
- **Movement trails** — recent position history
- **Waypoints** — Meshtastic waypoints when the protocol provides them. Create via the Map control or right-click on the map (`WaypointEditorDialog` → `onSendWaypoint`); edit unlocked owned waypoints from the marker popup.
- **Traceroute overlay** — Node Detail **Show traceroute on map** stores hop ids in `mapTraceRouteStore` and draws polyline/markers via `buildTraceRouteOverlay` (empty-state when hops lack positions).
- **Emergency incidents** — open MECP rows with coordinates (all registered protocols)
- **MGRS grid** — search-and-rescue grid (off by default)
- **Weather forecasts** — parsed forecast circles from marked weather bots
- **Sensors** — temperature / humidity / pressure from telemetry
- **TAK units** — contacts from the local TAK gateway and remote relay
- Diagnostic **Route weights**, **Anomaly halos**, and **Congestion halos** when those engines have data
- **Measured RF links** — NeighborInfo / MeshCore neighbours / MeshCom mheard SNR edges, plus 0-hop self→peer SNR when NeighborInfo is empty (optional age window; weak links dashed; both ends need map GPS)
- **Busy paths** — recent local RX activity thickened on matching edges
- **RX hearability** — measured RSSI/SNR circles from local packets (not DEM coverage)
- **Who can hear me** — peers that list your radio in NeighborInfo / MeshCore neighbours / MeshCom mheard; display-only, no TX probe (local 0-hop RX is not treated as peer reception)
- **Alert sectors** — client-side circle sectors with enter/exit log (distinct from Meshtastic waypoint geofence fields)
- **Crisis mode** — high-contrast incident-focused chrome and a local crisis note log (no radio settings change)

An **unplotted** chip shows how many heard nodes lack map coordinates. **My nodes** opens a watched-nodes glance (online/quiet + session packets since local midnight). Quiet/return desktop notifications stay separate.

Overlays are vector layers drawn on top of the basemap. If nodes have latitude/longitude from RF, MQTT, SQLite, or your session, markers and trails can still render when the basemap is blank or only partly cached.

### Imported vector overlays (KML / KMZ / GeoJSON)

Under **Imported overlays** you can load a **local** GeoJSON, KML, or KMZ file onto every Map tab (LoRa and Reticulum). Each layer can be toggled, faded with an opacity slider, or removed. Visibility and opacity are remembered with the layer data.

| Cap / rule          | Value                                                                 |
| ------------------- | --------------------------------------------------------------------- |
| Max file size       | about **50 MB**                                                       |
| Max imported layers | **16**                                                                |
| Local files only    | OS file dialog in the main process — no network KML / `NetworkLink`   |
| Safe KML subset     | Point, LineString, Polygon, MultiGeometry; DOCTYPE/ENTITY rejected    |
| KMZ                 | Zip extract into a unique temp dir (`mesh-kmz-…`); no ground overlays |

v1 does **not** fetch remote KML URLs, apply full KML styling, or draw KMZ ground-overlay imagery.

Use **Measure** to click a multi-point distance line on the map (`km` / `mi` total). Use **LOS profile** to pick two endpoints (map clicks or node markers) and plot a terrain cross-section with first Fresnel-zone clearance for 915 / 868 / 433 MHz. Elevation samples come from a cached Open-Meteo lookup, or from offline SRTM tiles if you downloaded them under **Layers → Offline maps → Offline elevation (DEM)**. Site planner can toggle **Terrain coverage** for DEM-shadowed footprints (approximate when ground elevation is unknown). **Alert sector** on the left rail places client-watched circles. **Show my location** recenters on your resolved position when one is available.

**Live traffic** (not Overview) includes an always-visible **Replay** scrubber over a session 24h observation buffer; the live window remains the short real-time feed. Replay sits in the Live traffic header chrome and does not require opening Filters. Status chrome also shows packets/min and known-node count. Inspector hop locations can **Watch** / **Unwatch** local radio nodes. Filters include **Chatter** for Beacon/CoreScope events that already carry decoded `messageText` (no Chat store write; CoreScope has no channel-history catch-up).

---

## Custom map sources

**Storage & custom sources** (under Offline maps) lets you add a confirmed XYZ tile server or import an MBTiles package. Caps from the shared validator:

| Cap                    | Value                                    |
| ---------------------- | ---------------------------------------- |
| Max custom sources     | **16**                                   |
| Name                   | up to 60 characters                      |
| Attribution (required) | up to 200 characters                     |
| XYZ URL template       | HTTPS only, up to 2048 characters        |
| Per-XYZ view-cache     | 256 MiB (oldest tiles evicted first)     |
| Single custom tile     | 2 MiB                                    |
| MBTiles import         | 2 GiB max; PNG / JPEG / WebP raster only |
| Max zoom field         | 0–22                                     |

### Add custom XYZ source…

1. Enter a **Name**, an HTTPS **Tile URL** with exactly one `{z}`, `{x}`, and `{y}` after the host, and **Attribution**.
2. Optionally set **Highest zoom the server provides**.
3. Check the confirmation that you may use the host and that attribution is correct, then **Add source**.

Rules enforced before save:

- **HTTPS only** — no `http://`, no credentials in the URL, no custom ports, no IP literals or private/local hostnames.
- OpenStreetMap hosts are rejected — use the built-in basemap instead.
- Tile requests use only a source id (`mesh-tiles:`). Public source metadata may include the confirmed host, but never the raw URL template (so credentials cannot leak to the renderer).

Custom XYZ sources cache tiles you view by default. Bulk region download and **Auto-cache** stay off until you confirm **Allow offline region download** (you must have permission to cache those tiles). Built-in region download remains **USGS Topo only** (United States). For offline maps anywhere in the world without a custom server, import an **MBTiles** or **PMTiles** package.

### Import MBTiles package…

1. Choose a raster MBTiles file; the app inspects format and zoom range.
2. Confirm name, attribution, and permission, then **Import**.
3. The package is **copied into app storage** and served offline with no network fetch.

Vector MBTiles are rejected. Remove a source or **Clear cache** per source from the same section when you no longer need it.

---

## Offline maps

Viewed tiles for built-in and custom sources are written under the app **userData** `tile-cache/` directory (about **1 GiB** LRU across sources). Without internet, uncached areas look blank; cached tiles and overlays still render.

| Control                   | When it applies                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| **Download current view** | **USGS Topo** or attested custom XYZ — estimate → confirm tile count/size → download       |
| **Auto-cache when idle**  | Same sources as download                                                                   |
| **Clear tile cache**      | Frees the shared disk cache                                                                |
| View-cache only           | OSM light/dark, OpenTopoMap, HOT, CyclOSM, ÖPNVKarte; custom XYZ until offline attestation |
| Packaged offline          | MBTiles / PMTiles imports — worldwide                                                      |

USGS downloads pause when the network drops and resume after about 60 seconds of stable online. A single job is capped so a finished region is not immediately evicted by the LRU. Cancel stops the job. Outside the United States, USGS Topo is blank by design.

---

## Your position

The map resolves “you” in this order:

1. **Device GPS** from the connected radio (only a real non-zero fix counts as device GPS)
2. An active **saved / static** location from **App → GPS / Location**
3. Host / browser geolocation (when **Share my location** is on)
4. City-level **IP** fallback (when sharing is on and WAN is available; offline IP lookup returns immediately with no fix)

**Share my location** controls host GPS lookups and sending your position over the mesh. Radio GPS and saved locations still work locally for the map and distance filters when sharing is off. The app may ask **Still at …?** when a saved location is active. Coordinate format (Decimal Degrees or MGRS) is under the same GPS section.

---

## SAR tools

For search-and-rescue style work on any protocol map:

- **MGRS grid** — Layers → **MGRS grid**. Labels appear when the visible square count stays small enough to read.
- **Measure** — click points for a running distance total in km and mi.
- Bearing and range to another node appear in **Node Detail** when your position is a trusted fix (device or saved), respecting the miles/km setting in App.

Open MECP incidents with coordinates appear under **Emergency incidents**. See [EMCOMM](emcomm.md).

---

## Reticulum Map differences

On the Reticulum tab the Map is a **Discovery map** for opt-in **RMAP v4** interfaces your stack has heard (local view), not the LoRa node-position map.

- Filter by interface kind (LoRa, Backbone, I2P, TCP, Other).
- Markers need GPS on the announcing interface; your App GPS position can show as self.
- There are no Meshtastic/MeshCore movement trails or waypoints on this view.
- **Global map** opens [rmap.world](https://rmap.world/). Publish settings live under Network → RMAP.

Full behaviour: [Reticulum — Map / RMAP](reticulum.md).

---

## Weather forecasts and Sensors

**Weather forecasts** (Layers → **Weather forecasts**) draws circles for forecasts parsed from marked Meshtastic and MeshCore weather senders. Place names use a built-in gazetteer; optional online place lookup is under the weather filter settings. Forecasts expire about 12 hours after local receive time.

**Sensors** (Layers → **Sensors**) plots the latest temperature, humidity, pressure, IAQ, PM2.5, CO₂, lux, or wind speed from nodes that report environment telemetry (including MeshCore Cayenne LPP and Meshtastic MQTT). Pick the metric from the layer control; sparklines show recent history when available.

---

## Internet weather

Optional **Layers → Internet weather** overlays (default off) fetch live data over HTTPS when you enable them:

| Layer                          | Coverage                                                     | Notes                                                                                               |
| ------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Point forecast (click the map) | Global                                                       | Open-Meteo current + hourly + 7-day                                                                 |
| Temperature / wind fields      | Global                                                       | Open-Meteo grid samples for the viewport; temperature uses the App Telemetry °C/°F preference       |
| Radar                          | Global (RainViewer); higher detail in CONUS (NEXRAD via IEM) | RainViewer is regional (native zoom ≤ 7). Coverage gaps are normal over oceans and some land areas. |

Data is memory-cached for the session only (no weather disk cache). The map area you are viewing is sent to Open-Meteo and RainViewer (and IEM/NWS for US radar). Attribution appears on the map when layers are active.

Developer reference: [Internet weather](development/internet-weather.md).

---

## Troubleshooting

- [Map tab without internet (offline / no WAN)](troubleshooting.md#map-tab-without-internet-offline--no-wan)
- [Diagnostics and map](troubleshooting.md#diagnostics-and-map)
- [GPS "Location unavailable" or stuck on the map](troubleshooting.md) (GPS section under Diagnostics and map)
- Developer reference: [Offline maps (`mesh-tiles:` + tile cache)](development/offline-maps.md)

### Related

- [EMCOMM: MECP and Incident Command](emcomm.md) — incident markers
- [TAK gateway](tak.md) — TAK units overlay
- [Chat](chat.md) — sharing location from a conversation
- [Settings](settings.md) — GPS, map filters, retention of position history

## Waypoints and traceroute overlay

- **Waypoints (Meshtastic):** Map → Create waypoint opens an editor (name ≤ 29, description, icon, lock, expiry, geofence radius, bounding box, and enter/exit desktop notifications). Edit unlocked owned pins; delete-for-everyone still uses `expire: 1` via `onDeleteWaypoint` / `deleteWaypoint`.
- **Traceroute on map:** Node Detail → Show traceroute on map stores hop ids in `mapTraceRouteStore` and switches to Map. `MapPanel` draws hop markers + polyline via `buildTraceRouteOverlay`; empty state when hop positions are missing.
- **Message route on map:** Chat → a received RF message's **Show route on map** action stores the ordered sender/relay/self steps in `mapMessageRouteStore` and switches to the Map. The route drawer steps through each stop (Previous / Next, optional Play when reduced motion is off). A missing relay position splits the line; multiple contacts matching one path hash render as dashed “possible” branches and are listed together, never as one guessed relay. The route is session-only and clears on Close/Escape, protocol or identity change, and restart. MeshCore channel flood paths, MeshCom digipeater paths, and Meshtastic's last relay are supported; Reticulum has no route detail.

## PMTiles offline archives

Offline maps → **Reference PMTiles archive…** registers a `.pmtiles` file **in place** (no copy). The archive stays where you selected it; moving or deleting it makes the source unavailable until you re-add it. Only PNG, JPEG and WebP raster archives are accepted (not vector or AVIF). Remove unregisters the source and never deletes your file. This is the practical format for very large packs (tens of GB); MBTiles remains available and is still copied into app storage.

## World-wide offline place boundaries

Offline maps → **Offline place boundaries** imports a user-built SQLite boundary pack. With a pack, a positioned node reads **"In Roseville"** or **"Outside municipal limits · Douglas County"** (the admin2 label comes from the pack, e.g. County, Regional district, Borough). Without coverage, the existing worldwide nearest-place fallback shows **"Near Aurora · 8 km"**.

No boundary data is bundled. Build packs with `scripts/build/make_place_boundaries.py` from any Shapefile/GeoJSON (TIGER, Statistics Canada CSD, ONS, GISCO LAU, LINZ, state open data, or OSM extracts). Build-time dependencies are in `scripts/build/requirements-boundaries.txt`. Packs carry their own licence and attribution; OSM-derived packs are ODbL databases and must be kept separate from the GPL application and other sources. See `docs/development/offline-maps.md` for the schema and OSM recipe.
