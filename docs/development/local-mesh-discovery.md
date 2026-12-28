# Local mesh discovery (regional profile scan)

The **Discover local mesh** button in the Radio/Network area scans curated LoRa profiles one at a time: snapshot the current radio profile, retune, listen for decodable packets, then restore the original settings. It is a stepped profile scanner, not a wide-band RF sweep — LoRa only reports packets that match the tested center frequency, bandwidth, spreading factor, and coding rate.

## Shared regional catalog

Regional data lives under [`src/shared/regionalProfiles/`](../../src/shared/regionalProfiles/). Each source file records its upstream repository/URL, commit or retrieval date, and license:

| Protocol   | Source file(s)                                | Upstream                                                                          |
| ---------- | --------------------------------------------- | --------------------------------------------------------------------------------- |
| Meshtastic | `meshtasticRegions.json`, `meshtastic.ts`     | `meshtastic/firmware` `src/mesh/RadioInterface.cpp`, `src/mesh/MeshRadio.h`       |
| MeshCore   | `meshcorePresets.json`, `meshcore.ts`         | MeshCore app config API `https://api.meshcore.nz/api/v1/config`                   |
| Reticulum  | `reticulumRnodeProfiles.json`, `reticulum.ts` | Reticulum wiki `Popular-RNode-Settings` plus locally curated regulatory fallbacks |
| MeshCom    | `meshcomCountries.json`, `meshcom.ts`         | `icssw-org/MeshCom-Firmware` `src/country_profile.cpp`                            |

`catalog.ts` normalizes scan profiles and resolves protocol defaults. Existing protocol helpers (`meshcomCountryProfiles.ts`, `reticulumRnodeRfProfiles.ts`) re-export/use the shared catalog; the Reticulum sidecar reads the same JSON with `include_str!`.

### Meshtastic

`meshtastic.ts` ports the firmware region table, modem-preset parameters, region profiles (spacing/padding/preset lists/licensing), and the `resolveMeshtasticChannelFrequency` slot calculation (including djb2 channel-name hash and explicit/override slots). The connected radio's live `FromRadio.region_presets` map still wins in the Radio UI. Meshtastic stepped scanning is intentionally not offered because LoRa config writes reboot/reconnect the radio; discovery uses firmware **MeshBeacon** offers/heard beacons instead.

### MeshCore

`meshcore.ts` bundles the community `suggested_radio_settings` snapshot and a tolerant parser for the live API response (`parseMeshcoreSuggestedRadioSettings` keeps optional `network_settings.path_hash_size`). MeshCore `setRadioParams` applies live without a reboot. The scan driver snapshots `freq/BW/SF/CR/TX` from `selfInfo`, applies each profile with the same TX power, reports nodes whose `last_heard` changes during the dwell, and binds every write to an opaque connection/generation token captured at prepare so cleanup cannot target a successor connection. Token writes serialize per connection and re-check the expected radio settings under the write lock. A recovery record in `profileScanRecovery` is written before tuning (keeping the acknowledged and pending profile states separate), is cleared only after a current-connection cleanup, and on the next panel mount restores only if the radio still holds a scan-owned profile. Operator radio writes take exclusive ownership, cancel any active scan, and wait for its restore before applying, so newer operator settings are preserved.

### Reticulum

`reticulum.ts` exposes coordinated, community (Reticulum wiki), and fallback profiles; legacy aliases stay out of scan defaults. The scan driver patches an enabled `rnode` interface through the sidecar proxy (`PUT /api/v1/interfaces/:id`), checks the HTTP-200 `{ ok:false }` application result, and restarts the stack to activate the live RNode before each dwell. Scan-mode restarts pass `suppress_announces=true` so the sidecar skips startup/periodic outbound announces (LXMF delivery, telephony, Nomad, RNCP, propagation, RRC hub, rngit, resumable outbound, and maintenance sync) while scanning; restore uses a normal restart once the original profile is back. Scan PUTs carry `expected_rf` (frequency/BW/SF/CR/TX) and the sidecar compares it under its config lock, so a concurrent operator edit rejects the scan write instead of being overwritten; the driver also re-checks the live RF before the baseline, during hit collection, and before restore. The sidecar config serializer re-quotes interface values containing `#` so a scan round-trip cannot truncate a quoted IFAC passphrase. Peers are compared only when their `interface` matches the selected RNode's name, and only with the selected interface's baseline timestamps taken after activation. Temporary settings are journaled for crash recovery; restore and recovery verify the interface still holds the scan-applied profile (or original snapshot), clear the journal only after the stack activation succeeds, and retry an unfinished activation on the next recovery pass. Recovery skips interfaces owned by an active scan and reruns when ownership is released. Only RNode interfaces with a complete frequency/BW/SF/CR snapshot can be scanned (missing TX defaults to 7 dBm).

### MeshCom

MeshCom country profiles are generated data from the firmware table (including CR 4/6, preamble 8, and retired `EU` → `EU8` canonicalization). Because `--setctry` reboots the node (~15 s), MeshCom profiles are shipped in the UI as reference regional defaults only — automated stepping is capability-off. The Radio panel sends the canonical country code and persists `EU8` as the default.

## Scanner engine

- [`src/renderer/lib/radioProfileScan/steppedScan.ts`](../../src/renderer/lib/radioProfileScan/steppedScan.ts): sequential driver runner with `prepare`, per-profile `applyProfile`/`collectHits`, and a `finally` restore. Apply/collect failures stop further tuning and still restore; abort keeps partial hits and restores; restore failures are returned separately (`restoreError`).
- Protocol adapters: `meshcoreScan.ts`, `reticulumScan.ts`.
- Shared hook state: `useProfileScanRunner.ts` (module-level per-owner lock survives unmount/restore, and restore failures raise an app toast even if the panel unmounted); thin protocol hooks inject the adapter. `useRegionalProfileSelection.ts` shares profile checkbox selection.
- UI: `SteppedProfileScanPanel.tsx` renders the profile checklist, dwell selector (5/15/30/60 s), progress, cancel, restore error, and hit results. `LocalMeshDiscoverySection.tsx` hosts MeshCore scanning plus the Meshtastic MeshBeacon list/join and MeshCom catalog; `ReticulumLocalDiscoverySection.tsx` hosts the RNode scan on the Reticulum Radio/Network tab.

## Tests

- Catalog/upstream value tests: `src/shared/regionalProfiles/regionalProfiles.test.ts`.
- Engine/adapter tests: `src/renderer/lib/radioProfileScan/*.test.ts`.
- UI tests: `LocalMeshDiscoverySection.test.tsx`, `ReticulumLocalDiscoverySection.test.tsx`.
- Playwright: `e2e/local-mesh-discovery.spec.ts` connects the MeshCore TCP fixture, scans one selected profile for 5 s, checks the result/restoration, and asserts two `SetRadioParams` commands (apply + restore).
