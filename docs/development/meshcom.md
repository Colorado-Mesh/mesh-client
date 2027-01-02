# MeshCom protocol

MeshCom 4.0 is the fourth RF protocol (`meshcom`, rail monogram **CM**). It mirrors the MeshCore/Meshtastic LoRa spine (`ConnectionDriver` / `PacketRouter` / shared Chat·Contacts·Map·Radio·Diagnostics) with first-party codecs under `src/renderer/lib/meshcom/` — there is **no** MeshCom npm SDK, and MeshCore/`meshcore.js` codecs must not drive MeshCom wire frames.

Checklist / lessons for the next protocol: [adding-a-protocol.md](adding-a-protocol.md).

## Transports

| Transport       | Port / medium       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **EXTUDP**      | UDP **1799**        | Primary MVP. JSON `msg` / `pos` / `tele`. Node needs `--extudp on` + `--extudpip`. Main bridge: `src/main/ipc/udp-bridge.ts`.                                                                                                                                                                                                                                                                                                                    |
| **KISS/TCP**    | TCP **8001**        | AX.25 UI over KISS (`0x00`/`0x10`/`0x20`/`0xF0`). Optional HMAC when `--kiss auth on` (same `--passwd` as NET Console). Password stored per `host:port` (not global). Not Reticulum `kiss` / `ax25kiss`.                                                                                                                                                                                                                                         |
| **NET Console** | TCP **2323**        | Plaintext console after optional HMAC; `--setinfo on` for ExtUDP JSON lines; device `--` commands + `::{dst}text` chat. Single firmware session; LAN/VPN only. Password keyed per endpoint like KISS.                                                                                                                                                                                                                                            |
| **Serial**      | 115200 console      | `--` commands, `{CALL}text` inject, `--info` / `--setctry` / ExtUDP+KISS bootstrap.                                                                                                                                                                                                                                                                                                                                                              |
| **BLE**         | NUS + phone framing | Sidecar GATT session `gatt:meshcom` (same NUS UUID as MeshCore). Picker hides `RNode*` adverts and prefers `MC-<mac>-<call>` names; firmware pads notifies with trailing NULs (`blelen+2`) which the client strips before JSON parse. Connection panel **Signal** is scan-seeded (CoreBluetooth has no live GATT RSSI on the LoRa btleplug path) — see [adding-a-protocol.md §4.1](adding-a-protocol.md#41-host-link-ble-rssi-connection-panel). |

Shared constants: `src/shared/meshcomConstants.ts`.

### KISS / NET Console password auth (threat model)

ICSSW companion auth is **client-proves-password** only: the TCP peer sends `NONCE:`, the client replies `HMAC-SHA256(password, nonce_bytes)`, the peer answers `OK`/`FAIL`. There is **no TLS**, no pinned node key, and no mutual proof in the firmware greeting — Mesh Client cannot authenticate the peer before returning an HMAC without breaking wire compatibility. An on-path impersonator that elicits one HMAC can offline-guess a short `--passwd` (≤14 chars) and later use it against the real node. Mitigations in-app: per-endpoint password scoping (no A→B reuse), LAN/VPN-only guidance, and treating KISS/NET Console as a **trusted-network** console — not a WAN auth boundary. Stronger peer authentication would need a firmware protocol change.

## Identity and addressing

- Soft-normalize callsigns (`normalizeMeshcomCallsign`) — no hard ITU reject.
- Stable store key: `callsignToNodeId` → uint32; wire address remains the callsign.
- Chat: `*` = ALL (channel 0), groups = positive GRC ids, DM = channel `-1`.
- Digipeater path from comma-separated `src` → hop display (`messageRouteDetail: 'floodPath'`).

## Persistence

SQLite tables `meshcom_messages` / `meshcom_contacts` with IPC `db:*Meshcom*`. Hydration via `hydrateIdentityStoresFromDb('meshcom', …)`.

**App → Danger zone is protocol-aware:** **Clear Messages** uses `db:getMeshcomMessageChannels` + `db:clearMeshcomMessages` / `db:clearMeshcomMessagesByChannel` (channel `0` = ALL, `-1` = DM, positive = GRC id) and then rehydrates MeshCom from SQLite; it never touches the Meshtastic `messages` table. **Clear All Nodes** uses `db:clearMeshcomContacts` (MeshCom nodes are its saved contacts) and replaces the MeshCom node bucket. Both are scoped to `meshcomPersistIdentityId()` (`offline-meshcom`) plus pre-rebind `*` rows.

## Licensed amateur radio notice

MeshCom operates on region-selected ham LoRa frequencies (`--setctry` / Country Setting — worldwide profiles generated into `src/shared/regionalProfiles/meshcomCountries.json` and re-exported by `meshcomCountryProfiles.ts`). The table carries firmware CR 4/6, preamble 8, canonical `EU` → `EU8`, and `MAN`/`none` semantics. First enable in App → Protocols requires an i18n acknowledgment (`meshcom.licenseNotice*`); Connection panel shows a persistent hint. Distinct from Meshtastic’s licensed-ham frequency unlock toggle.

## App → Protocols (hide / stop)

MeshCom is **opt-in**: default `hiddenProtocols` includes `meshcom`. Unchecking **Enable MeshCom** in App → Protocols adds it to `hiddenProtocols`, which:

- Removes it from the protocol switcher (`enabledProtocolsFrom`)
- Skips RF auto-connect (`ProtocolAutoConnectCoordinator` `enabled: false`)
- Disconnects an active session and latches explicit-disconnect via `latchHiddenProtocolStop('meshcom')` → `meshcomSession` (so power-wake / reconnect will not revive it)
- Skips power-resume recovery while hidden

Re-enabling clears the latch and shows MeshCom again after the license acknowledgment (first time only).

## MQTT (Connection panel)

MeshCom has `hasMqttConnectionPanel: true` and `hasMqttHybrid: false`. Broker settings are **custom only** (no Meshtastic Official/Liam or MeshCore LetsMesh network presets) and live in their own storage:

| Key                                | Role                                                        |
| ---------------------------------- | ----------------------------------------------------------- |
| `mesh-client:mqttSettings:meshcom` | Active broker fields (+ secure `mqtt:meshcom` password)     |
| `mesh-client:mqttProfiles:meshcom` | Saved custom broker list (+ secure `mqtt:profiles:meshcom`) |

The Connection MQTT block is wrapped in a **collapsed** `SettingsCollapsible` unless a server, saved profile, or live MQTT session already exists — national MeshCom traffic is typically reached via the **node gateway** (`--gateway`), not a Meshtastic/MeshCore-style client MQTT chat feed.

Connect uses `mqttTransportProtocol: 'meshcom'` and a dedicated main-process adapter instance (same MQTT.js stack as MeshCore) so operators can point at a **custom broker for tooling**. MeshCom has **no MQTT chat/broker service as part of the protocol**, so Mesh-Client does **not** implement MeshCom MQTT chat ingest and will not treat that as a client parity gap. Ingest stays out of scope until MeshCom developers define and authorize a client-facing MQTT contract. Device-side gateway commands (`--gateway`, …) remain under Radio → Device Configuration.

**LoRa blocklist** (`loraBlocklist.ts` / App → blocked nodes) covers **Meshtastic, MeshCore, and MeshCom**, gated by the `senderBlocklist: 'lora-node'` capability. Block a MeshCom station from its Node Detail. ConnectionDriver dispatches MeshCom events through `PacketRouter`, and `attachMeshcomIngest` registers the MeshCom listener there, so the router drops a blocked callsign's text by its callsign-derived node id, which is stable across connects.

## Device configuration (Radio panel)

Capability `hasMeshcomDeviceCommands` also unlocks the **Radio** tab (`TAB_CAPABILITY_REQUIREMENTS` — MeshCom has neither `hasChannelConfig` nor MeshCore `hasJsonRadioConfigImport`). MeshCom has **no** Meshtastic protobuf config slices — every ICSSW [node command](https://icssw.org/en/meshcom-kommandos-cl-gw/) is applied as a `--` console line over Serial/BLE.

Radio → **Device Configuration** renders first-class sections (Display, Position / GPS, Sensors, Identity & groups, WiFi / Network, Gateway, Bluetooth, Neighbors, Mailbox, Status & debug, Power & OTA, KISS / misc) from the catalog in [`meshcomCommands.ts`](../../src/renderer/lib/meshcom/meshcomCommands.ts). UI: [`MeshComDeviceCommandsSection.tsx`](../../src/renderer/components/MeshComDeviceCommandsSection.tsx). Wire: Serial CRLF, NET Console CRLF, or BLE `0xA0` via [`meshcomDeviceCommands.ts`](../../src/renderer/lib/meshcom/meshcomDeviceCommands.ts). EXTUDP/KISS are chat-only (sections stay visible with a Serial/BLE/NET Console notice).

**Chat wire length:** Firmware (`v4.40a.11.14`) rejects serial/BLE/`sendMessage` text when length **> 160** and EXTUDP JSON `msg` when `strlen(msg) > 150` (ICSSW UDP docs agree on 150). The client mirrors those as **UTF-8 byte** budgets (prefix + body on serial/BLE; EXTUDP `msg` alone). Multi-byte national characters count as multiple bytes, so fewer _characters_ fit under the same cap. The composer uses a UTF-8 byte counter and may split long text into up to **9** `[i/N]` parts (unlike MeshCore’s single-packet policy).

**MeshCom RM / kocel commands:** `--battcal` and `--e22pa` (plus stock `--txpower`) live in the Power group. RM-only rows are gated with [`meshcomRmFirmware.ts`](../../src/renderer/lib/meshcom/meshcomRmFirmware.ts) using `FWVER` / settings `firmwareVersion` (e.g. `4.40a-rm5`). Known **stock** firmware blocks those sends with an error toast; **unknown** firmware still allows send and shows an “only on MeshCom RM / kocel” hint.

### Serial / BLE command badges

Each catalog row carries a `channel` in [`meshcomCommands.ts`](../../src/renderer/lib/meshcom/meshcomCommands.ts): **`app`** means the command can be sent from Serial **and** the BLE companion (`0xA0`); the Device Configuration UI labels these as App+Serial. **`serial`** is reserved for USB-console-only entries (none in the current ICSSW catalog). `meshcomCommandWire.ts` stays in the hot App path; load the full catalog only from the lazy Radio panel.

- **Read on connect**: after Serial/BLE attach, `refreshMeshcomDeviceSettings` loads the node’s current values — Serial via `--info` text parse + `--wx` weather dump, BLE via `{HELLO}` companion JSON (`TYP` I/SN/SW/G/SA/W/… then `CONFFIN`) with `--info` / `--wx` fallback. Firmware waits ~3s after HELLO before draining the config burst, so the BLE `CONFFIN` wait is 15s. Snapshot prefills Device User / Country and Radio command rows (`meshcomDeviceSettings.ts`) and seeds Telemetry.
- **Country Apply** (above Device Configuration) saves the canonical `meshcomCountryCode` (`EU` migrates to `EU8`) and, on Serial/BLE, sends `--setctry <code>` (reboots after ~15s on the node). The Discover local mesh panel lists MeshCom regional profiles for reference without automated stepping because of that reboot.
- **Auto `--settime`**: app setting `meshcomAutoSettime` (default off). When enabled, after each Serial/BLE connect the runtime sends `--settime yyyy.mm.dd hh:mm:ss` in host UTC.
- Meshtastic Device Role / Position / Power / WiFi / Display / Bluetooth shells stay off for MeshCom so the Radio tab is not an empty config heading.

## Dynamic APRS telemetry commands

ICSSW [dynamic telemetry compilation](https://icssw.org/en/telemetrie-dynamisch-zusammenstellen/) (`--parm` / `--unit` / `--eqns` / `--values` / `--ptime` / `--tel`) is in the Sensors group of [`meshcomCommands.ts`](../../src/renderer/lib/meshcom/meshcomCommands.ts) (Device Configuration / console). Packets go RF→MeshCom server→aprs.fi and are hidden from the APP by design — no dedicated builder UI. Value token names include `press`, `hum`, `temp`, `onewire`, `co2`, `gasres`, `batt`, `proz`, `vbus`, `vcurrent`, `qnh`.

## Callsign watchlist

App → Notifications → MeshCom callsign watchlist stores base callsigns (SSID ignored). When MeshCom ingest hears a matching **`msg`** or **`pos`** (not bare `node_info` POS refreshes), it plays the DM notification tone and fires an OS notification (30s cooldown per base call).

## Network time liveness

Inbound text whose payload **starts with** `{CET}` (gateway/network clock, ~every 5 minutes — firmware prefix match) updates [`meshcomNetworkTime.ts`](../../src/renderer/lib/meshcom/meshcomNetworkTime.ts). Live traffic: `PacketRouter` records the beacon and skips the message store; ingest only drops `{CET}` rows that arrive as in-memory **`text_message`** events (it does not delete SQLite/history). **Hydration** copies stored messages straight into the message store, so legacy `{CET}` rows saved before this filter may still appear in chat after restart until manually cleared or aged out. Connection → radio link tile shows the last network time and age as a mesh/gateway liveness hint (distinct from BLE/serial link-up).

## MeshMap (meshmap.oevsv.at)

Companions do **not** POST to [MeshMap](https://meshmap.oevsv.at/). Gateways upload POS/telemetry to MeshCom servers over UDP; MeshMap reads that server feed. Mesh Client feeds MeshMap only by causing the linked node to TX POS that a gateway hears (`--sendpos`, GPS/`--setlat`/`--setlon` push, `--track`, or `--gateway on` on a site node).

The MeshCom **Map** panel links to MeshMap and offers **Send POS** (push known coords when available, then `--sendpos`). The in-app map is local contacts only — it is not MeshMap.

## Device telemetry

`MESHCOM_CAPABILITIES.hasBatteryTelemetry` / `hasEnvironmentTelemetry` are on. Sources:

| Source                                                   | Battery | Environment                       |
| -------------------------------------------------------- | ------- | --------------------------------- |
| BLE `TYP` I (`BATP`/`BATV`) + `TYP` W                    | yes     | yes                               |
| Serial `--info` (`BATT`) + `--wx` (`TEMP`/`HUM`/`QFE`/…) | yes     | yes                               |
| EXTUDP `tele` / `pos` (`batt`)                           | yes     | `tele` sensors; `/S=` UV on `pos` |

BLE `TYP` `W` optional keys `UVI`, `WSPD`, and `WGST` (firmware 12.24) are absent when the sensor is off or has no sample. `UVI` is stored as UV index. `WSPD` / `WGST` are km/h on the wire and stored as m/s (`windSpeed` / `windGust`). Serial `--wx` in 12.24 prints sensor on/off lines but no numeric UV or wind values, so a serial-only refresh does not fill those fields. EXTUDP `tele` `uv` and the position-comment tag `/S=` feed the same UV field. The map sensor layer can show UV index and wind speed from those readings.

Outbound firmware `tele` JSON (`extern_tele_json.h` TLM-04) uses `temp1` / `qfe` / `gas`; client→node injection still uses `temp` / `press` / `gasres`. [`meshcomExtUdpCodec`](../../src/renderer/lib/meshcom/meshcomExtUdpCodec.ts) accepts both shapes (`temp1`→`temp`, `qfe`→`press`, `gas`→`gasres`) and keeps `uv` when present.

`MeshComProtocol` emits `telemetry` DomainEvents; `meshcomIngest` patches the node row and `recordEnvironmentReading('meshcom', …)`. The runtime also listens for chart points and seeds from the settings snapshot after connect / Telemetry refresh (HELLO can race ahead of ingest attach).

## BLE phone APRS (`@` frames)

Firmware prepends `0x40` to LoRa APRS buffers for the APP (`ble_phone_frame.h`). Client decoder: [`meshcomAprsPhone.ts`](../../src/renderer/lib/meshcom/meshcomAprsPhone.ts) — text (`:`), position (`!`), ACK (`0x41`). After CONFFIN refresh, BLE sends a `0x20` UTC timestamp packet (`phone_commands`).

## Chat destinations (ALL / GRC / DM)

| Destination | Wire                            | `channelIndex` |
| ----------- | ------------------------------- | -------------- |
| ALL         | `*` / plain serial text         | `0`            |
| GRC group   | `{n}text` / EXTUDP `dst` digits | positive `n`   |
| DM          | `{CALL}text`                    | `-1`           |

Send honors `SendMessageOptions.channelIndex` for groups ([`meshcomChannel.ts`](../../src/renderer/lib/meshcom/meshcomChannel.ts)). When a DM peer `destination` is set, that callsign wins over a stale positive GRC `channelIndex` (Chat keeps the last group pill when opening a DM tab). SQLite `channel_idx` allows **-1..99999** (GRC ids, not Meshtastic 0–255 slots).

**Routed destinations (`--via`):** a sender with `--via on` and a via call transmits its destination as `VIA,...,<dest>` (firmware `checkVia()`), and EXTUDP `dst` carries that whole path. The addressee is the text after the last comma (firmware `decodeAPRS`, `msg_destination_call`), and [`parseMeshcomExtUdp`](../../src/renderer/lib/meshcom/meshcomExtUdpCodec.ts) reads it that way for EXTUDP datagrams and serial / NET Console JSON lines, so a routed ALL or GRC message stays in its channel and a routed DM keeps its real addressee.

### GRC groups (ICSSW)

Named catalog: [`meshcomGrcGroups.ts`](../../src/renderer/lib/meshcom/meshcomGrcGroups.ts) (from [ICSSW GRC Gruppen](https://icssw.org/en/meshcom-grc-gruppen/)). Firmware listen filter is up to **six** ids via `--setgrc a;b;…` (first = master); bare `--setgrc` clears. Empty filter shows all GRCs; with ≥1 booking, only matching groups reach the APP. Group **9** (LOC) is HF-cloud only.

**Chat pills:** ALL + device listen slots (`GCB` / `--info`) + locally opened ids + history-discovered ids ([`buildMeshcomChatChannels`](../../src/renderer/lib/meshcom/meshcomGrcGroups.ts)). Chat “+” opens [`MeshComGrcChatManager`](../../src/renderer/components/MeshComGrcChatManager.tsx); Radio → Identity uses [`MeshComGrcEditor`](../../src/renderer/components/MeshComGrcEditor.tsx) (slots + `--nomsgall`). Channel-menu **Remove group** hides a pill ([`meshcomGrcHiddenChannels.ts`](../../src/renderer/lib/meshcom/meshcomGrcHiddenChannels.ts) + local remove) and unbooks it from the node listen filter via `--setgrc` when device commands are available; ALL (`*`) cannot be removed. Re-opening with “+” clears the hide tombstone. ExtUDP/KISS inbound chat uses the same listen + own-callsign gate (see [EXTUDP RX filter](#extudp-local-bind-udp-1799)); overheard foreign DMs are not stored as DM tabs.

**Transport badges:** Incoming MeshCom bubbles show text **RF** or **GW** (not Meshtastic Wifi/Globe icons). GW comes from phone APRS `viaServer` (hop bit `0x80`) or KISS RX meta `gatewayRelay` (`snr===0 && rssi===99`), stored as `receivedVia: 'network'`; otherwise `'rf'`. Tooltips: “Received via RF” / “Received via gateway”.

**DM delivery:** `hasChannelDeliveryAck: true`. On transports that can emit peer delivery ACKs (**BLE** phone `0x41`, **KISS/TCP** `ackNN`), outbound DMs stay `sending` until `meshcomRoutingAckSideEffects` settles the row or a ~6 minute timeout. **EXTUDP** and **USB serial** have no peer-delivery ACK the client consumes — DMs ack on wire accept there. Firmware `v4.41a` adds EXTUDP `{"type":"msgid",…}` (id assigned to a sent `msg`) and `{"type":"ack","msg_id","status",…}` datagrams; `parseMeshcomExtUdp` drops them (unknown type) until EXTUDP delivery tracking is wired. Firmware message ids are `((gwId & 0x3FFFFF) << 10) | (node_msgid & 0x3FF)` (`loop_functions.cpp` / `msgid_counter.h`); KISS returns the assigned id in `TX_RESULT`, BLE ACKs reference the full id or the low `{NNN}` suffix. ALL/GRC ack on wire accept on every transport.

## MHEARD

BLE HELLO `TYP` **MH** JSON and serial `--mheard` rows parse into `node_info` / contact upserts ([`meshcomMheard.ts`](../../src/renderer/lib/meshcom/meshcomMheard.ts)).

## Hardware IDs

[`meshcomHwIds.ts`](../../src/renderer/lib/meshcom/meshcomHwIds.ts) maps on-air / EXTUDP `hw_id` to abbreviations (ICSSW protocol table + firmware README / WebDesk through ~61). Unknown ids display as `HW#n`.

## Firmware release watch

`pnpm run update` runs `check_meshcom_upstream` against [icssw-org/MeshCom-Firmware](https://github.com/icssw-org/MeshCom-Firmware) published releases (`MESHCOM_UPSTREAM_WATCH_ENTRIES` in `scripts/update.sh`). On a newer tag, review EXTUDP/BLE/serial wire sources and country profiles, then bump `reviewed-ref`. That pin is for maintainers only — it does not drive the in-app “latest” fetch.

**Reviewed at `v4.42a`** (wire-compatible; no client changes required). Prior review `v4.41a.12.24`:

- **`v4.42a`:** `phone_commands.cpp`, `ble_phone_frame.h`, `phone_frame.h`, `kiss_functions.cpp`, `extern_tele_json.h`, and `country_profile.cpp` are unchanged; RF profiles and BLE/EXTUDP JSON keys are unchanged. EXTUDP `pos` latitude/longitude now round to 4 decimals half away from zero instead of truncating (`EXTUDP-ROUND-01`); the client already parses JSON numbers. The STOR announce (server mailbox call list) and its `--stor` command were removed; the client never consumed them. HN neighbour reports may now carry an optional positive RSSI (`CALL,rssi,snr;`) and gateways upload received reports to the server; BLE phone frames still ignore `HN` destinations (`meshcomAprsPhone`). New firmware-only settings/commands: `--ina226 off` now persists (`node_ina226off`), and EORA-S3-400TB adds `--radioosc`; neither changes existing client wire paths. Service-node telemetry falls back to LoRa when the gateway server link is silent; rows in `meshcomCountryProfiles`/`meshcomDeviceSettings` are unaffected.
- **`v4.41a.12.24`:** `extudp_functions.cpp`, `phone_commands.cpp`, `kiss_functions.cpp`, and `phone_frame.h` are unchanged. Country RF profiles (`freq` / SF / BW) are unchanged; `TRACK_FREQ_NONE_SENTINEL` moved to the header. BLE `TYP` `W` may add optional `UVI` / `WSPD` / `WGST` after the fixed keys; `mergeMeshcomBleWeather` stores them (wind converted from km/h to m/s) and clears a field when a later `W` packet omits that key. SE/S1 sensor-register builders were extracted to `ble_sens_json.h` with the same keys. Phone-gateway `0x47` frames use a dedicated BLE drain slot; mesh-client parses unknown length-prefixed types as `binary` and does not consume them. JSON overflow logs changed from `[JSON];overflow;` to `sys.fail what=json`; overflowed documents are still dropped.
- **Serial:** the console ignores UART input while the node transmits on LoRa and discards what arrived at TX end; lines with control bytes or invalid UTF-8 are dropped whole (`SER-JUNK-01`, `serial_line_guard.h`). Client lines (printable/UTF-8 + CRLF) pass, but a command sent during a beacon/relay TX can be lost — refresh paths (`--info` / `--wx`) already tolerate a missing reply.
- **Phone session:** one phone session at a time across BLE and the new LAN **AppLink** WebSocket; the newest authenticated session wins and the other transport is closed (`phone_link.h`). A MeshCom phone app on AppLink can bump a mesh-client BLE session and vice versa.
- **BLE phone frames:** layout unchanged (`phone_frame.h`); malformed or truncated frames are now dropped instead of over-read.
- **Country:** `EU` (0) is retired and runs as `EU8` (same freq/SF/BW). UK/UK8 nRF52 CR and the EA preamble changed — neither is modeled in `meshcomCountryProfiles.ts`.
- **EXTUDP:** `msg` cap still 150 bytes; new `ack` / `msgid` / `reg` datagrams (see DM delivery).
- **`v4.41a.12.19.PA`:** BLE `TYP` `W` keys are unchanged and now always finite (`0` = no reading). EXTUDP `tele` may add `uv` and `pressure_alt`; the client stores `uv` and still ignores `pressure_alt`. `--nopmother` also drops foreign DMs on KISS when the operator enables it (default off). Country RF profiles are unchanged; the 869.525 MHz band check is a firmware rounding fix.
- **`v4.41a.12.20` / `v4.41a.12.20.P`:** `phone_commands.cpp` and `ble_phone_frame.h` are unchanged. Country RF profiles are unchanged. BLE `TYP` `W` adds integer `VOK` / `VBAD` sensor-validity masks; `mergeMeshcomBleWeather` reads only the existing TEMP/TOUT/HUM/GAS/CO2/PRES/QNH keys. EXTUDP JSON keys are unchanged; overflowed documents are dropped instead of truncated (`parseMeshcomExtUdp` already rejects invalid JSON). Serial `--info` may add `Low power:` lines; the regex parser ignores them. `--wx` refreshes sensors before the dump. `v4.41a.12.20.P` vs `v4.41a.12.20` is CI, the download helper, and two variant version strings only.

**Connection firmware line:** BLE companion JSON reports spaced `FWVER` (`4.40 a`) plus TYP `IS1` `BDATE` (`YYYYMMDD-HHMMSS`); serial `--info` prints `--MeshCom 4.40a (build: …)`. [`formatMeshcomInstalledFirmware`](../../src/renderer/lib/meshcom/meshcomHwIds.ts) maps those into the same shape as [MeshCom-Firmware](https://github.com/icssw-org/MeshCom-Firmware/releases) tags (`4.40a.11.22`), not the raw BDATE stamp.

**In-app update check:** With a MeshCom radio `configured` and a device firmware string, `FirmwareUpdateNotifier` fetches GitHub `/releases/latest` (`hasFirmwareUpdateCheck: true`) and compares lettered versions (`4.40a.11.22` vs `v4.40a.11.22`) in [`firmwareCheck.ts`](../../src/renderer/lib/firmwareCheck.ts). Same toast / Connection indicator pattern as Meshtastic and MeshCore. USB device flash stays off (`hasDeviceFirmwareFlash: false`).

## Capability gates

`MESHCOM_CAPABILITIES` in `BaseRadioProvider.ts`. Shared MeshCore-style panels are on where firmware supports them; Rooms BBS and MeshCore repeater admin stay off (`hasRoomServersPanel: false`, `modulesTabUsesRepeatersLabel: false`).

**Sniffer / Stats:** `hasRawPacketLog: true`. `MeshComProtocol` emits `meshcom_rx` at the same RX sites as chat ingest; `meshcomRawPacketSideEffects` fills a 2500-entry ring on `useMeshcomRuntime`. `App.tsx` branches `protocol === 'meshcom'` for Stats/Sniffer **before** the Meshtastic fall-through (`RawPacketLogPanel` / `PacketDistributionPanel` `variant: 'meshcom'`).

**Map / live traffic:** Local-radio live traffic is on (`buildMeshcomLiveTrafficEvents` from the sniffer buffer). Digipeater callsigns resolve via `callsignToNodeId`; missing positions leave partial routes; gateway (`viaServer`) frames are labeled without Beacon/CoreScope. Overview + MeshMap link/`--sendpos` remain as before — see [MeshMap](#meshmap-meshmapoevsvat).

**RF tab:** `hasRfStats: true`. Histograms use node SNR/RSSI; noise floor is RSSI−SNR estimate / empty only — firmware has no LocalStats. Node-detail RF “all OK” findings stay gated off overheard SNR alone (`supportsNodeRfDiagnosticFindings`).

**Contact import:** Callsign JSON/CSV import is wired (`meshcomContactImport` + Nodes Import) **without** `hasContactImportExport` (that flag enables MeshCore QR/pubkey/offload). Export already uses callsign columns via `nodeExportRows`.

**MHEARD / Graph:** `applyMeshcomMheardStations` sets `hopsAway` / `path` / `neighbors` so VIA stations hang under digipeater hubs. `hasOnDemandNodeStatus: true` runs MeshCom `--mheard` only (never MeshCore `requestRepeaterStatus`). `hasNeighborInfo` stays false.

**Chat channels:** ALL (`*`, index 0) plus device listen / local / history GRC pills (named via ICSSW registry) — never MeshCore PSK channel pills.

## EXTUDP local bind (UDP 1799)

Each Mesh Client instance binds **one** local UDP socket on **1799** for EXTUDP (`udp-bridge.ts`). A second copy of the app on the same machine, or another process holding that port, yields `EADDRINUSE` on connect — disconnect other copies or stop the conflicting process, then retry.

**Device address:** the MeshCom address field is shared by EXTUDP / KISS TCP / NET Console. With no saved connection it starts **empty** — never prefill the KISS loopback (`127.0.0.1:8001`), which is meaningless for EXTUDP. Enter the gateway's LAN address (`192.168.1.x`) or restore a saved connection; KISS/NET placeholders include the port.

At connect, the bridge resolves a hostname to a canonical IPv4 and filters inbound datagrams to that peer (not the unresolved hostname string).

**Own-TX chat filter:** the node reflects local sends back as EXTUDP `msg` with `src` = NODE callsign. [`MeshComProtocol`](../../src/renderer/lib/protocols/MeshComProtocol.ts) drops those chat lines when SOURCE matches the linked operator callsign (or a recent outbound `dst`+`msg` echo). EXTUDP/KISS never read firmware settings, so Radio → Device User / Identity (`--setcall`) persists the callsign per endpoint in `meshcomOperatorCallsign.ts` and replays it on connect; the runtime then sets `myNodeNum` and repairs any `from: 0` outbound rows. A foreign station repeating recent outbound text is never adopted as self — without an explicit/authoritative callsign the row stays unresolved rather than risking misattribution. POS/tele from self are kept for the map and telemetry.

**RX “for this node?” chat filter:** Firmware ExtUDP/KISS forward **all** LoRa text; the Heltec display/BLE path only shows ALL, booked GRC (`--setgrc` / empty = all GRCs), and DMs to this callsign. Mesh Client mirrors that for **chat** via `meshcomDestinationIsForNode` in [`meshcomChannel.ts`](../../src/renderer/lib/meshcom/meshcomChannel.ts) (applied in `emitExtUdpEvents` / `emitKissEvents`): foreign DMs and non-listen groups do not create `text_message` rows (Sniffer `meshcom_rx` / contacts still update). Operator callsign must be set (Radio → Identity / per-endpoint store) or inbound DMs are suppressed. Listen ids come from `getMeshcomListenGroupIds()` (device-settings snapshot, and published immediately after Chat/Radio `--setgrc` book/unbook so newly booked groups are not dropped before refresh). Successful device `run` advances a settings generation so an in-flight `refreshSettings` started before `--setgrc` cannot commit a stale snapshot over that publish. Pure ExtUDP often has an empty list ⇒ all GRCs, matching empty GCB. `--nomsgall` / `emgrp` are not modeled on ExtUDP. Clear leftover false DM history with the existing clear-DM action (no auto-migration). BLE phone frames stay firmware-filtered and do not use this gate.

**Self map marker:** Map self is a star (`isSelf`); peers are circles. Do not synthesize a fallback self marker when `myNodeNum` is `0` (that produced a ghost `Node-0` star beside the real callsign contact). `setOwner` and learned callsign paths sync `myNodeNum` via `callsignToNodeId` like BLE/serial settings.

## Serial console `{CALL}text`

- **TX:** `{CALLSIGN}payload` directs the injection to that callsign (or `{groupId}` for GRC).
- **RX:** firmware echoes use the **sender** callsign inside braces (see ICSSW `sendReply` / `:{CALL}` forms), so `{OE1BBB-2}hello` attributes `from` = `OE1BBB-2`. Own-callsign / recent-outbound echoes are filtered the same way as EXTUDP.

## BLE phone framing

ICSSW `ble_phone_drain.h` documents **one BLE notify = one phone frame**. The client does not scan past a leading `0x40` APRS shortcut in the same chunk — firmware does not concatenate multiple frames in one notify.

## Key source files

| Area             | Path                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------ |
| Protocol adapter | `src/renderer/lib/protocols/MeshComProtocol.ts`                                      |
| Transports       | `src/renderer/lib/protocols/meshcom/MeshComTransport.ts`                             |
| Codecs           | `src/renderer/lib/meshcom/*`                                                         |
| Device commands  | `meshcomCommands.ts`, `meshcomDeviceCommands.ts`, `MeshComDeviceCommandsSection.tsx` |
| Runtime          | `src/renderer/runtime/useMeshcomRuntime.ts`                                          |
| Ingest           | `src/renderer/lib/ingest/meshcomIngest.ts`                                           |
| Theme            | burgundy scale in `styles.css` / `protocolTheme.ts` (ICSSW `#a2182f`)                |
