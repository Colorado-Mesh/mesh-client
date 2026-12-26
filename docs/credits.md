# Credits

## Authors

**[Joey (NV0N)](https://github.com/rinchen)** created the original [Meshtastic Mac Client](https://github.com/Colorado-Mesh/meshtastic_mac_client): a Python/PyQt6 desktop app for macOS. Driven by the lack of native, BLE-capable options for macOS, Joey initially shared the tool with the Colorado Meshtastic community. As interest grew, he matured the app by integrating MeshCore and Reticulum support to meet expanding user needs.

**[M3SHGH0ST](https://github.com/cj-vana)** has made significant contributions to mesh-client (more than 100,000 lines of code), spanning core product work across the Electron app and related systems.

### Contributors

- [dude.eth](https://github.com/defidude) - Ported the concept to Electron, enabling cross-platform support across Mac, Linux, and Windows
- megabear - KD5IHC created the icon
- [Soord](https://github.com/soord)
- [WB3IHY](https://github.com/WB3IHY)
- [Letark](https://github.com/Letark) - Apple code signing & notarization CI
- FuzzyChaos (ADL) - Donation for devices
- [M0Rf30](https://github.com/M0Rf30) - Flatpak Electron packaging
- [ashortgrayble](https://github.com/ashortgrayble) - Colorado Mesh style guide (color scales, type, radius and elevation)
- [W0RMT](https://github.com/RobertMTalbot)
- [cappuccinocosmico](https://github.com/cappuccinocosmico/) - NixOS and Nix Flake Packaging
- [Kimball Hutchins](https://github.com/klhutchins1)

## Boundary pack data

Boundary packs are user-imported and are not bundled. The builder supports these sources; packs carry their own licence and attribution:

- U.S. Census Bureau TIGER/Line (public domain)
- Statistics Canada census subdivisions (Statistics Canada Open Licence)
- Québec MRNF administrative boundaries (CC-BY 4.0) and Ontario municipal boundaries (Open Government Licence – Ontario)
- Office for National Statistics / OS Boundary-Line (Open Government Licence v3)
- Eurostat GISCO LAU (free reuse with attribution; verify redistribution terms)
- Land Information New Zealand (CC BY 4.0)
- OpenStreetMap administrative boundaries (ODbL 1.0, © OpenStreetMap contributors) — ODbL packs stay separate from the GPL application and from other sources

## Colorado Mesh

Thanks to the [Colorado Mesh](https://coloradomesh.org) community for fostering open-source Meshtastic, MeshCore, and Reticulum development in Colorado.

## Acknowledgements

We were inspired by features from these projects:

- [Meshtastic](https://github.com/meshtastic): Open-source, off-grid mesh communication ecosystem
- [MeshCore](https://github.com/meshcore-dev): Lightweight hybrid routing mesh protocol for packet radios
- [Reticulum](https://reticulum.network/): Cryptographic mesh networking stack; mesh-client integrates via rsReticulum/rsLXMF sidecar
- [rngit-rs](https://github.com/rettui-dev/rngit-rs): Git over Reticulum client and hosting library embedded in the Reticulum sidecar (Reticulum License)
- [meshcore-open](https://github.com/zjs81/meshcore-open): Flutter client for MeshCore devices
- [meshtastic-cli](https://github.com/statico/meshtastic-cli): Terminal UI for monitoring Meshtastic mesh networks
- [Mesh Monitor](https://meshmonitor.org/): Web-based mesh network monitoring dashboard
- [CoreScope](https://github.com/Kpa-clawbot/CoreScope): Self-hosted MeshCore network analyzer; inspired Live traffic packet visualization, hop animation, and regional CoreScope feeds
- [MeshCore Beacon](https://github.com/MeshCore-Beacon/beacon-docs): Public MeshCore map/API contract; inspired regional Beacon feeds and live packet observation grouping on the Live traffic map
- [Ratspeak](https://github.com/ratspeak/Ratspeak): Primary reference for the Reticulum/rsReticulum/rsLXMF stack, sidecar IPC patterns, and peer interop ([rsReticulum](https://github.com/ratspeak/rsReticulum), [rsLXMF](https://github.com/ratspeak/rsLXMF))
- [MECP](https://mecp.radio/) ([protocol](https://github.com/mecp-org/MECP), [engine/app](https://github.com/mecp-org/mecp-app)): Mesh Emergency Communication Protocol — structured emergency text for LoRa mesh (engine GPLv3; language packs CC BY 4.0; protocol CC0)
- [MeshCoreTracker](https://github.com/CopIXus/MeshCoreTracker): GPS tracker firmware for MeshCore radios; inspired parsing of compact tracker-fix messages (`!MT1`) with role tags and rename-safe, identity-based TAK marker IDs
- [MeshcoreToTAK](https://github.com/CopIXus/MeshcoreToTAK): MeshCore-to-TAK gateway firmware; inspired role-based CoT styling, ordered unit-name filters, MeshCore channel to TAK GeoChat mirroring, and MIL-STD-2525 contact symbology
- [MeshcomWebDesk](https://github.com/DH1FR/MeshcomWebDesk): MeshCom desktop companion; EXTUDP + KISS/TCP, NET Console, and HMAC challenge-response auth
- [gomeshcom-client](https://github.com/logocomune/gomeshcom-client): MeshCom web companion; EXTUDP / serial / NETConsole protocol docs and transport behavior
- [Live Mesh Map World](https://github.com/sauveteur71/live-mesh-map-world): Self-hosted Meshtastic/MeshCore live map; inspired measured RF links, hot corridors, terrain coverage, packet replay, alert sectors, and crisis map mode
- [Meshpoint](https://github.com/KMX415/meshpoint): LoRa concentrator gateway dashboard; inspired Topology Links / weak-link styling, measured RSSI hearability circles, and unplotted-node map chrome
- [MESHTop](https://github.com/HamRadioDude/MESHTop): MeshCore desk map/messenger; inspired watched-node glance, day/night basemap, live rate chrome, who-can-hear-me overlay, Live traffic watch-from-hop, and regional Chatter feed
- [NOTORYX / MeshMayhem SARNEG](https://meshmayhem.org/sarneg/): Field digit code (SARNEG) and SARDOT bearing/distance overlay for mesh chat; inspired NOTORYX-compatible `[SARNEG]` / `SARNEG1:` wire format and chat encode/decode UX
- [wadamesh](https://github.com/ALLFATHER-BV/wadamesh): Touch-UI MeshCore firmware for ESP32 handhelds; inspired PMTiles offline-map archives, cross-client MeshCore reaction interop, offline place naming, the mesh radar (constellation) view, per-node traffic reporting, contact-card chat messages, message route replay, radio health history, path-hash collision reporting, Link Test / Rep Check, the mesh analytics views (traffic mix, hops, path-hash widths, adverts, heard repeaters, links, route flap, SNR, DX), the MeshCore terminal, and the WADAMESH device bridge (WebSocket companion transport plus separate web-console window)

### Bundled binaries

Application source (Electron main / preload / renderer) is **GPL-3.0-or-later**; see [docs/license.md](license.md).

| Binary                  | License           | Role                                                                                     |
| ----------------------- | ----------------- | ---------------------------------------------------------------------------------------- |
| `mesh-client-reticulum` | AGPL-3.0-or-later | Spawned Reticulum/LXMF sidecar (separate process; see [docs/reticulum.md](reticulum.md)) |

### Bundled fonts

| Font / file                                                                                                                 | License         | Role                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MeshClientNomadMono.woff2` (JetBrains Mono Nerd Font Mono, subset)                                                         | OFL-1.1         | Nomad Micron viewer monospace + Nerd/FA PUA icons ([OFL](../src/renderer/assets/fonts/OFL-JetBrainsMonoNerdFont.txt))                                |
| `assets/fonts/plex/*.woff2` (IBM Plex Sans and IBM Plex Mono, latin, latin-ext and cyrillic subsets, from Fontsource 5.3.0) | OFL-1.1         | App UI typeface, bundled so it works offline ([OFL](../src/renderer/assets/fonts/plex/OFL-IBMPlex.txt))                                              |
| `emoji-picker-element-data` (dev dependency; its English data, built from emojibase-data 17.0.0, is bundled at build time)  | Apache-2.0, MIT | Linux emoji picker data, bundled so it works offline instead of loading from a CDN ([licenses](../src/renderer/assets/emoji/LICENSE-emoji-data.txt)) |

### Vendored

| Source / file                                                                                                                                                                                                                          | License           | Role                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `micron-parser-js`                                                                                                                                                                                                                     | MIT               | Nomad Micron (.mu) → HTML (RFnexus)                                                                                                                                                                |
| `src/renderer/lib/mecp/engine/` ([mecp-org/mecp-app](https://github.com/mecp-org/mecp-app); freetext from [mecp-org/MECP](https://github.com/mecp-org/MECP) 1.6.0)                                                                     | GPLv3             | MECP encode/decode engine                                                                                                                                                                          |
| `src/renderer/lib/mecp/languages/*.json`                                                                                                                                                                                               | CC BY 4.0         | MECP localized code/category strings (see upstream `LICENSE-LANGUAGES`)                                                                                                                            |
| `resources/geo/cities15000.tsv` ([GeoNames](https://www.geonames.org/))                                                                                                                                                                | CC BY 4.0         | Offline place lookup for weather forecasts on the map (`scripts/build-geo-gazetteer.mjs`)                                                                                                          |
| `reticulum-sidecar/vendor/ratspeak-vault/` and `ratspeak-api/` ([ratspeak/ratspeak-core](https://github.com/ratspeak/ratspeak-core))                                                                                                   | AGPL-3.0-or-later | Ratspeak identity vault (Argon2id passcode sealing); upstream commit cited in `VENDOR.txt`                                                                                                         |
| `src/renderer/lib/reticulum/lxmface.ts` ([ratspeak/LXMFace](https://github.com/ratspeak/LXMFace), adapted from [download13/blockies](https://github.com/download13/blockies))                                                          | MIT               | Deterministic identicon SVG for LXMF destination hashes                                                                                                                                            |
| `src/renderer/lib/flasher/` `rnode.ts`, `nrf52DfuFlasher.ts`, `binaryUtils.ts`, `displayUtils.ts`, `md5.ts`, `firmwareConfigs.ts`, `firmwareDownloadUrls.ts` ([liamcottle/rnode-flasher](https://github.com/liamcottle/rnode-flasher)) | MIT               | RNode KISS protocol, nRF52 DFU flasher, helpers and product catalog ported from rnode-flasher ([license](../src/renderer/lib/flasher/LICENSE-rnode-flasher.txt))                                   |
| `src/renderer/lib/meshcoreMqttIataAirports.json` (derived subset of [michaelhart/iata](https://github.com/michaelhart/iata) `airports.csv`; GitHub SPDX [CC-BY-SA-4.0](https://github.com/michaelhart/iata))                           | CC-BY-SA-4.0      | Compact MeshCore MQTT Area IATA picklist (code/name/city/lat/lon). Regenerated via `pnpm run docs:iata-airports`; includes documented coordinate overrides (e.g. JUH) when upstream rows are wrong |

### Chat translation

The statically bundled Mozilla Bergamot JavaScript loader is MPL-2.0; its modified source,
upstream revisions and checksums are in [the vendor notes](../src/main/translation/vendor/README.md),
with the [MPL-2.0 notice](../src/main/translation/vendor/LICENSE-MPL-2.0.txt).
The fastText loader/code is MIT ([license](../src/main/translation/vendor/LICENSE-fastText.txt)).
These loaders are the only third-party translation code shipped in the installer.

After explicit opt-in, the app downloads Mozilla's Bergamot WASM and translation models
([mozilla/translations](https://github.com/mozilla/translations), MPL-2.0), fastText WASM
(MIT), and the fastText `lid.176.ftz` language-identification model. The latter is trained on
Wikipedia, Tatoeba and SETimes and is **CC-BY-SA-3.0**; see
[fastText's model attribution](https://fasttext.cc/docs/en/language-identification.html) and
[the license](https://creativecommons.org/licenses/by-sa/3.0/).
The identification data is used unchanged; translation models are decompressed without
modifying their data. No model, vocabulary, language-ID file or translation WASM is bundled.

### AI conversation summaries

The optional offline engine bundles [wllama](https://github.com/ngxson/wllama) and
[llama.cpp](https://github.com/ggml-org/llama.cpp) under MIT. Their notices ship in
`dist-electron/main/ai-licenses/`. After explicit download, the catalog offers Apache-2.0
[Qwen2.5](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) weights, plus
[Llama 3.2](https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct) under the
[Llama 3.2 Community License](https://github.com/meta-llama/llama-models/blob/main/models/llama3_2/LICENSE).
Built with Llama. Llama downloads include the full license and Meta attribution notice.
GGUF quantizations are published by [Qwen](https://huggingface.co/Qwen) and
[bartowski](https://huggingface.co/bartowski). On Apple
Silicon, optional MLX 4-bit packs come from [mlx-community](https://huggingface.co/mlx-community)
and run via [mlx-swift](https://github.com/ml-explore/mlx-swift) /
[mlx-swift-lm](https://github.com/ml-explore/mlx-swift-lm) in the staged `mesh-ai-mlx` helper.
Immutable revisions, sizes and checksums are in `src/main/ai/local/modelManifest.ts`.
No model weights ship in the installer.

## Third-party licenses

npm runtime and development dependency licenses are generated from `package.json` in [third-party-licenses.md](third-party-licenses.md). Transitive licenses are gated by `pnpm run check:licenses`; Rust sidecar crate licenses are gated by `pnpm run check:rust-licenses`.
