# Mesh-Client

> Cross-platform **Electron** desktop client for **Meshtastic**, **MeshCore**, **MeshCom** (CM), and **Reticulum (LXMF)** on **macOS**, **Linux**, and **Windows** — **BLE**, **USB serial**, **Wi-Fi/TCP**, **MQTT**, local **SQLite** history, **routing diagnostics**, **16-language UI**, plus a Ratspeak-compatible Reticulum sidecar (**Games**, **encrypted paper**, **LXST voice**, Nomad, RRC Chat/Hub hosting, Remote). EMCOMM support via MECP & TAK.

![License](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)
[![CI Build](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/ci.yaml/badge.svg)](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/ci.yaml)
[![Build/Release Electron App](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/release.yaml/badge.svg?event=push)](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/release.yaml?query=event%3Apush)
[![Flatpak Build](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/flatpak.yaml/badge.svg)](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/flatpak.yaml)
![GitHub release (latest by date)](https://img.shields.io/github/v/release/Colorado-Mesh/mesh-client)
[![Publish Docs](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/docs.yml/badge.svg)](https://github.com/Colorado-Mesh/mesh-client/actions/workflows/docs.yml)
![Discord](https://img.shields.io/discord/1436156966648152271?label=chat&logo=discord)
[![Architecture diagram](https://gitdiagram.com/diagram-badge.svg)](https://gitdiagram.com/colorado-mesh/mesh-client?utm_source=readme&utm_medium=badge)

> [!NOTE]
> **Mesh-Client is a 100% volunteer-run project.** It is designed, coded, tested, translated, documented, and supported entirely by unpaid volunteers in their spare time. There is no company or paid staff behind it. Response times on issues and pull requests depend on volunteer availability, and every contribution helps: bug reports, testing on real radios, translations, docs, and code. See [CONTRIBUTING.md](CONTRIBUTING.md) or say hello in [Discord](https://discord.com/invite/McChKR5NpS).

**For everyone, everywhere.** We welcome community participation and collaboration in the development of this project!

> [!NOTE]
> **No cryptocurrency.** Mesh-Client does not do anything with cryptocurrency and contains no cryptocurrency code or dependencies.

Releases and build artifacts are published on [GitHub](https://github.com/Colorado-Mesh/mesh-client); source is also manually mirrored to [gitworkshop](https://gitworkshop.dev/npub1wwaq5gyk7yljly3cwl3wleuk79nz63ukpp2a6lq5x4q9s9r4nrgqjk3dlv/relay.ngit.dev/mesh-client).

---

## Why

### Mesh-Client: The Universal Desktop Suite for Mesh Networks

Reliable Desktop Power. Local Persistence. Total Insight.

While official mobile apps cover the basics, desktop power users often face a fragmented ecosystem: limited desktop options for MeshCore, MeshCom, and Reticulum (LXMF), inconsistent support across operating systems, and persistent sync issues on macOS. Mesh-Client fills those gaps with a high-performance desktop experience that unifies **Meshtastic**, **MeshCore**, **MeshCom**, and **Reticulum** in one app.

With a dedicated local SQLite database, Mesh-Client keeps message and node history across restarts, subject to configurable retention limits. Diagnostic logs are stored separately in rotating local files. It provides one reliable hub for Meshtastic, MeshCore, MeshCom, and Reticulum (via an AGPL Rust sidecar), delivering a unified workflow regardless of protocol or hardware.

**Why Mesh-Client?**

- **Durable message history:** Local SQLite storage with configurable retention limits.
- **Universal protocol support:** One consistent interface for Meshtastic, MeshCore, MeshCom, and Reticulum (rail protocol switcher, MT / MC / CM / RN; MeshCom burgundy; Reticulum yellow; LXMF DMs, RRC hub chat, Nomad, Remote, Games, and LXST voice via sidecar).
- **Advanced mesh visibility:** Routing diagnostics and mesh health insight that mobile apps often skip.
- **Desktop-first workflow:** MQTT integration (Meshtastic/MeshCore/MeshCom custom brokers); for Reticulum, LXMF DMs / encrypted paper / propagation, RRC, LRGP Games, LXST voice, and rnsh/rncp Remote — aimed at Ratspeak-compatible peers.
- **Cross-platform stability:** A feature-rich experience across macOS, Linux, and Windows.

From real-time diagnostics to durable local history, Mesh-Client delivers the desktop visibility serious mesh users require.

**Protocol scope:** Mesh-Client focuses on **RF mesh** networking—LoRa and related radio meshes. Additional protocols are in scope when they support that kind of RF mesh path. Internet-only messaging stacks are out of scope. Amateur-radio (ham) protocols are welcome when they meet the same RF-mesh bar; Mesh-Client is for everyone, everywhere, and is not gated or targeted specifically at people with a ham radio license. Protocols that already ship may still use internet transports _alongside_ RF.

**Platform notes:**

- **Linux BLE**: uses the same reticulum-sidecar **btleplug** GATT path as macOS/Windows (no Web Bluetooth). Ensure BlueZ is running (`systemctl status bluetooth`); see [docs/development-environment.md](docs/development-environment.md#linux-bluetooth-ble).

---

## Screenshots

Captured from the running desktop app with synthetic demo data and a simulated radio.
Names, messages, node IDs, and positions are fictional; these views do not show live network activity.
Select any image to view it at full size.

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/images/chat.png"><img src="docs/images/chat.png" height="200" loading="lazy" alt="Chat with channels, direct messages, hop counts, and delivery status" /></a><br />
      <b>Chat</b> — channels, DMs, hop counts, and delivery status
    </td>
    <td align="center" width="33%">
      <a href="docs/images/map.png"><img src="docs/images/map.png" height="200" loading="lazy" alt="Map with node positions, live traffic, and offline basemaps" /></a><br />
      <b>Map</b> — node positions, live traffic, and offline basemaps
    </td>
    <td align="center" width="33%">
      <a href="docs/images/node-detail.png"><img src="docs/images/node-detail.png" height="200" loading="lazy" alt="Node detail with signal, battery, telemetry, and routing" /></a><br />
      <b>Node detail</b> — signal, battery, telemetry, and routing for one node
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/images/diagnostics.png"><img src="docs/images/diagnostics.png" height="200" loading="lazy" alt="Diagnostics with hop anomalies, hidden terminals, and noisy channels" /></a><br />
      <b>Diagnostics</b> — hop anomalies, hidden terminals, and noisy channels
    </td>
    <td align="center" width="33%">
      <a href="docs/images/graph.png"><img src="docs/images/graph.png" height="200" loading="lazy" alt="Peer communication graph across the mesh" /></a><br />
      <b>Graph</b> — peer communication graph across the mesh
    </td>
    <td align="center" width="33%">
      <a href="docs/images/stats.png"><img src="docs/images/stats.png" height="200" loading="lazy" alt="Packet statistics and distribution by device and type" /></a><br />
      <b>Stats</b> — packet counts and distribution by device and type
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/images/sniffer.png"><img src="docs/images/sniffer.png" height="200" loading="lazy" alt="Live packet sniffer with type, SNR, RSSI, and hop details" /></a><br />
      <b>Sniffer</b> — live packet log with type, SNR, RSSI, and hop details
    </td>
    <td align="center" width="33%">
      <a href="docs/images/RF.png"><img src="docs/images/RF.png" height="200" loading="lazy" alt="RF signal and SNR distribution across observed nodes" /></a><br />
      <b>RF</b> — signal and SNR distribution across observed nodes
    </td>
    <td align="center" width="33%">
      <a href="docs/images/connection.png"><img src="docs/images/connection.png" height="200" loading="lazy" alt="Radio and MQTT connection settings" /></a><br />
      <b>Connection</b> — radio and MQTT connection settings
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/images/repeaters.png"><img src="docs/images/repeaters.png" height="200" loading="lazy" alt="MeshCore repeater status, neighbors, trace, and CLI" /></a><br />
      <b>Repeaters</b> — MeshCore repeater status, neighbors, trace, and CLI
    </td>
    <td align="center" width="33%">
      <a href="docs/images/mecp.png"><img src="docs/images/mecp.png" height="200" loading="lazy" alt="MECP emergency request and report composer" /></a><br />
      <b>MECP</b> — emergency request and report composer
    </td>
    <td align="center" width="33%">
      <a href="docs/images/nomad.png"><img src="docs/images/nomad.png" height="200" loading="lazy" alt="Nomad Network page browsing" /></a><br />
      <b>Nomad</b> — browse Nomad Network pages
    </td>
  </tr>
  <tr>
    <td align="center" colspan="3">
      <a href="docs/images/language-selection.png"><img src="docs/images/language-selection.png" height="160" loading="lazy" alt="Interface language selector with 16 languages" /></a><br />
      <b>Language</b> — switch the interface between 16 languages
    </td>
  </tr>
</table>

---

## Key Features

<!-- docs-site:features:start -->

Mesh-Client supports **four mesh stacks** in one desktop app. Use the **protocol switcher** at the top of the rail (MT / MC / CM / RN; Meshtastic green, MeshCore cyan, MeshCom burgundy, Reticulum yellow) to focus a tab; the other sessions stay connected in the background. Opt in to MeshCom under App → Protocols (licensed amateur-radio notice on first enable).

| Protocol   | Transport focus                                    | Deep-dive doc                                                                                                      |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Meshtastic | BLE, USB serial, HTTP, TCP (4403), MQTT (protobuf) | Sections below + [diagnostics](docs/diagnostics.md)                                                                |
| MeshCore   | BLE, USB serial, TCP, MQTT (JSON v1)               | Below + [parity doc](docs/meshcore-meshtastic-parity.md)                                                           |
| MeshCom    | EXTUDP (:1799), KISS/TCP (:8001), USB serial, BLE  | [MeshCom development](docs/development/meshcom.md) — callsign mesh; worldwide `--setctry` bands                    |
| Reticulum  | Sidecar stack: TCP, I2P, Auto, RNode USB/BLE/Wi‑Fi | [reticulum.md](docs/reticulum.md) · [Games](docs/reticulum-games-parity.md) · [IPC](docs/reticulum-sidecar-ipc.md) |

### Meshtastic Features

Operator guide: [Meshtastic guide](docs/meshtastic.md).

**Radio & Channel Configuration**

- Edit channels: name, PSK, and role; 36 current region presets plus UNSET and deprecated UA_868, and 15 current modem presets plus deprecated LONG_SLOW and VERY_LONG_SLOW. On firmware 2.8+, the modem preset list follows the radio's per-region preset map (allowed presets, region default, licensed-only bands)
- **Firmware 2.7 / 2.8 parity**: long names are limited to **24 UTF-8 bytes** (emoji count as several bytes); LoRa **Apply** stays disabled until the LoRa config loads from the device; when firmware 2.8 renumbers a node from its public key, chat history and saved remote-admin keys follow it to the new node number (only when the new number matches the key)
- **Channel URL import/export** (Radio tab): generate, copy, preview, and apply `https://meshtastic.org/e/#…` or `meshtastic://` links (same ChannelSet protobuf format as the Android/web clients); replace all channels or add-only mode
- Device roles: Client, Router, Tracker, Sensor, TAK, and more
- **Display**, **Bluetooth**, and **Power** settings on the Radio tab (screen/LED, pairing, sleep, and power limits)
- Per-channel MQTT gateway uplink (RF → MQTT)
- **Administration** tab: reboot, shutdown, factory reset, NodeDB reset (optional preserve favorites), reboot-to-OTA, and enter DFU (local radio only; OTA/DFU disabled when **Configure node** targets a remote node)

**MQTT**

- Subscribe to a broker to receive mesh traffic over the internet; **AES-128/256-CTR** decryption (16- or 32-byte channel PSKs), automatic RF deduplication, **cross-transport chat dedup** (when the same message arrives on MQTT and RF within ~10 minutes, one bubble is kept and the transport badge upgrades to **both**), **exponential MQTT reconnect backoff** (60s base, capped at 45 minutes; faster retry on connack timeout), and an **active node cache** that periodically refreshes presence information so MQTT-only and RF+MQTT nodes stay visible even when your radio is offline
- **Channel PSKs** on the Connection tab: base64 keys per line (`ChannelName=base64` or `ChannelName@index=base64` when your local slot differs from the MQTT topic name); multiple keys per channel name are supported; LongFast default is always tried; keys from the Radio tab sync automatically when the radio is connected (custom named keys are not overwritten by the default public PSK on sync). Inbound MQTT text is attributed using the **topic channel name** (receiver-local slot), not the sender's `MeshPacket.channel`
- **MQTT-only chat identity**: when sending without a connected radio, outbound `from` uses your last known RF node id when available, otherwise a stable per-install virtual id (persisted in app settings)
- **Enable TLS (mqtts / wss)** toggle for private brokers (not only port 8883/443); optional **Allow insecure TLS** for self-signed or non–public CA chains
- **Per-channel MQTT uplink** (RF → MQTT) uses each channel’s real name and PSK when publishing
- Transport indicator (RF / MQTT / both) on received messages; MQTT chat is not automatically rebroadcast by the client; optional firmware MQTT downlink follows the radio’s proxy and channel settings
- Enter your broker URL, topic, and optional credentials in the MQTT section of the Connection tab; settings persist across sessions
- **Saved MQTT profiles**: save the current broker settings as a named profile (for example "Chicago"), then switch, rename, or delete profiles from the MQTT card; switching to a profile with a different broker waits until you disconnect and reconnect MQTT

**Module Configuration**

- Telemetry module (device, environment, air quality intervals), MQTT relay, Serial, External Notification, Store & Forward, Range Test, Canned Messages, Neighbor Info, Ambient Lighting, Detection Sensor, Pax Counter, Remote Hardware, Traffic Management, TAK, Status Message, Mesh Beacon, Audio (when exposed by firmware), and **RTTTL** (ringtone); editable from the **Modules** tab in firmware-dependent order (not strictly alphabetical)
- **ConfigApplyNotice** at the top of Radio, Modules, and Security reminds you that changes persist to the device and may require reboot; **Apply** stays disabled until each config slice hydrates from the device so defaults cannot overwrite live settings
- **Remote Hardware (GPIO)**: configure pins and apply module settings; live GPIO status stream when the module is enabled
- **Module status displays**: Range Test, Serial, Store & Forward, Remote Hardware (GPIO), and IP Tunnel (status-only) show packet counts and last-received timestamps when the corresponding module is enabled on the device
- **Store & Forward chat history**: after RF configure, the client may request `CLIENT_HISTORY` on the first primary router heartbeat (capped messages/window, 15 min cooldown, 5 min offline gate; opt-out in App settings). Use **Catch up from Store & Forward** in Chat for manual fetch. Replayed text shows a **Store & Forward** badge; MQTT reconnect floods within ~30 s are treated as history and deduped

**Security**

- **Meshtastic — Device → Security (PKI)**: DM key management; sign data and export/import the private key from the device. Administration keys/settings and per-node **key backup / restore** live on **Device → Admin**.
- **MeshCore — Device → Admin** (partial): per-node **key backup / restore** (full public + private pair); **Device → Security** keeps sign and export/import private key. Meshtastic PKI admin sections are hidden (`hasSecurityPanel` is true for both protocols; capabilities differ).
- **DM / device key backup / restore:** **Backup Keys** stores the connected **local** radio’s **public and private keys** in a **per-node** SQLite archive encrypted with Electron `safeStorage` (requires OS-backed key storage). Meshtastic indexes by `nodeNum`; MeshCore by `nodeId`. Backing up a second radio does **not** overwrite the first. **Restore Keys** applies the archive for the connected node; **Restore from backup…** picks any archived entry (factory reset / node id change). Hidden for remote configure targets. See [Key backup and cryptography](docs/key-backup-and-crypto.md) (includes **backing up before moving Meshtastic nodes to MeshCore**).
- **PKC remote node administration** (Meshtastic, firmware 2.5+): **Configure node** selector on Radio, Modules, Security, and Administration tabs to edit another node’s settings through your connected local radio; **Configure node remotely** from node detail when a per-node admin key is saved; **Copy** public key in Security for one-time trust setup. Paste a remote node’s admin public key in node detail (base64, `base64:…`, or 64-char hex). PKI uses the mesh NodeDB key when present, with stored admin-key fallback. Requires a **connected local Meshtastic radio** — MQTT-only sessions cannot administer remote nodes.

**Advanced tools** (Meshtastic only — see [Meshtastic guide](docs/meshtastic.md#advanced-tools))

- **Key verification** (firmware 2.7+): compare a security number; mark trust manually or via XEdDSA when the peer supports it
- **Remote shell** (`REMOTE_SHELL_APP`): risk acknowledgement required; airtime and lost-output caveats apply
- **XMODEM** upload/download on the local USB/serial radio only
- **Firmware lockdown** status and auth when the device reports lockdown support
- **Mesh Beacon**: configure the module, review heard offers, and join an offered channel
- **Cayenne LPP charts** on Device → Telemetry when Cayenne packets are decoded (Meshtastic only); environment-shaped Cayenne fields are also saved to history

**Network Diagnostics**

- **Protocol-scoped rows**: The shared Diagnostics tab filters findings to the **active protocol** — Meshtastic/MeshCore show LoRa routing + RF rows only (including MeshCore **High Companion TX Queue**); Reticulum shows `reticulum/*` interface/path/LXMF rows only (sidecar health, propagation sync stuck/failing, interface-down alerts no longer bleed onto LoRa tabs). Map halos, node-list badges, and node detail routing sections use the same filter.
- **Network health**: status band **Healthy / Attention / Degraded** plus error and warning counts. **Degraded** applies only when routing error count ≥ 3; fewer errors use **Attention** so small issues don't paint the whole panel red
- **Single table** from `diagnosticRows` (routing trace rows + RF rows), searchable; rows persist across sessions with an optional restore banner; **max age** (1–168 hours) trims stale routing (24 h default) and RF (1 h default) rows
- **Foreign LoRa overhear** (Meshtastic and MeshCore tabs with a connected listener): MeshCore-heard, Reticulum RNS, other-Meshtastic, and unknown LoRa classes from decode-fail logs and dual-radio RX; 90-minute window; MeshCore repeater conflict escalation above 5 pkt/min
- **Mesh congestion attribution**: orange banner when mesh-wide routing stress is present; duplicate-traffic block in node detail when relevant
- Routing anomaly detection: **hop_goblin** (distance-proven over-hopping; **Meshtastic-only**), **bad_route** (high duplication; close-in distance variant Meshtastic-only), **route_flapping** / **path_instability** (MeshCore PathUpdated events), **impossible_hop**, **weak_link** (MeshCore per-hop SNR from trace); with remediation suggestions and severity levels
- **Channel Utilization History**: 24h CU timeline chart for the connected node in DiagnosticsPanel (fed by LocalStats / device-metrics ingest, not only NodeInfo)
- Anomaly badges inline in node list; status aura circles on the map; congestion halos toggle; global and per-node MQTT ignore
- **Environment Profile** segmented control; Standard (3 km), City (1.6× threshold), Canyon (2.6× threshold)
- **Trusted location only**: distance checks (Impossible hop, Hop goblin, suboptimal route) measure only from a trusted position: this session's radio GPS fix, or a saved location you confirmed this launch (or marked "doesn't move"). With an approximate IP / browser position or an unconfirmed saved location, those checks pause and the Diagnostics panel asks you to set your location

> See [Diagnostics Reference](docs/diagnostics.md) for a full reference on what triggers each finding and how to interpret it.

**Environment Telemetry**

- Push-based environment charts (temperature, humidity, pressure, air quality, wind, particulates, …) from Meshtastic telemetry packets and MQTT, shown in **Device → Telemetry**. Charts use saved history (up to 7 days) with a per-node selector; environment charts appear only after a sensor-equipped node reports.
- **MeshCore**: request Cayenne LPP sensor telemetry from a contact's node detail (or enable telemetry push); the same Device → Telemetry panel charts saved history.
- **Reticulum**: environment telemetry is not supported; Device → Telemetry stays hidden.
- **Sensor history and map layer**: environment readings from RF, MeshCore remote telemetry, Meshtastic MQTT, and mappable Cayenne LPP fields are saved to SQLite (per identity) and shown on the Map as a **Sensors** layer (temperature, humidity, pressure, IAQ, PM2.5, CO₂, lux, wind; node popups include sparklines). History loads are capped (newest 2,000 nodes per identity, 500 points per node)
- **Weather forecasts layer**: channel forecast posts from senders marked as weather senders are placed on the Map (**Layers → Weather forecasts**) at the named place, or near the sender when the place can't be found. Each place shows its newest forecast, and wx broadcasts drop off the map **12 hours** after they were sent — including posts loaded from chat history at startup
- **Internet weather** (opt-in, **Layers → Internet weather**): click-anywhere Open-Meteo forecast, temperature/wind overlays, and radar (RainViewer global; NEXRAD in CONUS). Online only; session memory cache — see [Maps: Internet weather](docs/maps.md#internet-weather)

**Packet Redundancy**

- Per-node redundancy score derived from the last 20 observed packets; `+N` echo count in the node list; collapsible Path History in node detail

**TAK Server (CoT Gateway)**

- **TAK** tab (Network rail section) on Meshtastic, MeshCore, MeshCom, and Reticulum: local CoT TLS gateway (port 8089) so ATAK / WinTAK / iTAK clients can see mesh nodes on their maps
- Feeds enabled protocols at once (node online windows, RMAP interfaces, optional own Reticulum position); positions refresh every 5 minutes
- Certificates, ATAK data package, remote TAK server relay (mTLS or plain TCP), channel and DM messaging in ATAK, unit filters/icons, and Meshtastic ATAK plugin messages — full operator guide: [TAK gateway](docs/tak.md)
- **MECP in ATAK**: served-channel / DM reports and incident spot markers; optional MAYDAY alarm — see [TAK messaging](docs/tak.md#messaging-in-atak) and [EMCOMM: Reports in ATAK](docs/emcomm.md#reports-in-atak)

---

### Desktop shell (all protocols)

- **Multi-protocol switcher**: Meshtastic, MeshCore, MeshCom, and Reticulum run simultaneously; per-protocol unread badges (Meshtastic green, MeshCore cyan, MeshCom burgundy, Reticulum yellow — the Reticulum total is LXMF Chat + **RRC** + **Games**; Games also has its own tab badge); passive toast notifications when an inactive protocol receives traffic
- **Localization**: 16 languages via static JSON bundles; fully offline — see [Localization & Languages](docs/localization.md)
- **Accessibility**: modal focus trap, screen reader labels, reduce-motion and **Use 24-hour time** toggles in App → Appearance — see [Accessibility Checklist](docs/accessibility-checklist.md)
- **Colors** (App → Appearance): customize theme tokens including chat/RRC **message action** bar and button hover colors; optional **Show background** on the action bar and **Always show message actions**
- **Log panel**: live stream, **Analyze** heuristics, export/delete; Reticulum sidecar lines tagged `[ReticulumSidecar]`
- **SQLite persistence**: protocol-scoped history and settings; DB export/import/clear in the App tab; **Export for GitHub** (zip: debug snapshot + logs) and **Export for Developer** (includes full SQLite — share privately only)
- **Local API** (App → Local API): optional loopback-only HTTP/WebSocket API for scripts and companion tools — identity directory, scoped nodes/messages with cursor pagination, chat send (including Reticulum destination hashes), and live events; optional Basic auth, rate limits, and browser-request refusal. See [Local API reference](docs/development/local-api.md)
- **Updates & tray**: update status in the status bar; system tray unread badge when the window is backgrounded
- **Launcher settings search**: Ctrl/Cmd+K finds panels and individual settings; choosing a setting opens its panel, expands the section, scrolls to the row, and focuses it — see [Settings and shortcuts](docs/settings.md)
- **Stats** (packet distribution) and **Sniffer** (raw packet log) in the Monitor section on all four protocols (Meshtastic, MeshCore, MeshCom, Reticulum) — see [Diagnostics: Stats](docs/diagnostics.md#16-stats-panel-packet-distribution) and [Diagnostics: Sniffer](docs/diagnostics.md#17-sniffer-raw-packet-log)
- **Enable / disable protocols** (App → Protocols): turn off protocols you don't use. A disabled protocol is hidden from the switcher, disconnected, and skipped by auto-connect, autostart, and sleep/wake recovery; with one protocol left, the switcher is hidden
- **First-run setup**: a fresh install asks which protocols you will use (with what each one needs), then walks through each chosen protocol's Connection tab, opening the Reticulum setup guide on the Reticulum step. Every step can be skipped, and the choice can be changed any time in App → Protocols
- **Firmware update toast**: **Don't remind me** silences the toast for that release (per protocol); it returns when a newer release ships — see [Firmware guide](docs/firmware.md#firmware-update-toast)
- **Developer announcements**: a dismissible strip at the top of the window shows short notices from the maintainers (outages, "please update", news), fetched from a JSON file in this repo; plain text only, and nothing shows when offline. See [`docs/service-announcements.md`](docs/service-announcements.md)

### Shared RF features (Meshtastic, MeshCore & MeshCom)

These sections apply to the LoRa companion-radio stacks (MeshCom joins the shared Chat / Contacts / Map / Connection shell; see [MeshCom Features](#meshcom-features) for CM-specific transports). See [Chat](docs/chat.md), [Maps](docs/maps.md), [TAK](docs/tak.md), and [Firmware](docs/firmware.md). Reticulum uses the sidecar model documented under [Reticulum Features](#reticulum-features) below.

**Connectivity**

- **Bluetooth LE**: pair wirelessly via sidecar **btleplug** GATT on all platforms; startup auto-reconnect can run without a user gesture. **Reticulum** BLE (RNode / BLE Peer) shares the same sidecar process and may coexist on a **different** MAC — see [Reticulum BLE coexistence](docs/reticulum.md#interface-management-connection-tab).
- **USB Serial**: plug in via USB; auto-reconnects silently on startup (saved port signature matches the same physical device across re-enumeration)
- **WiFi / HTTP / TCP**: Meshtastic offers **WiFi/HTTP** (REST, one packet per request) and **WiFi/TCP (fast)** (native binary streaming on port **4403**, same framing as USB serial — much faster NodeDB sync on large networks); MeshCore uses TCP on port **5000** by default; remembered addresses **auto-connect on launch** (same coordinator as serial/BLE) and support quick reconnect after drops
- **Multi LoRa mode**: Meshtastic, MeshCore, and MeshCom stay connected while you switch views; per-protocol unread badges; passive toasts on background traffic
- **Connection status in the status bar**: device, MQTT, and TAK indicators pulse **red** after an unexpected disconnect; manual stop/disconnect stays gray; in-progress connect keeps yellow

**Chat**

- Send/receive messages across channels with per-transport delivery badges and delivery ACK / failure states
- **Translate messages** in Chat, MeshCore Rooms, and RRC, including saved messages while disconnected. Open **App → Translation**, enable offline translation, and download the language packs you need. The engine and packs are optional downloads; the installer includes no translation binaries. Select your target language and **Languages I read** before enabling automatic translation. Auto-translation uses only offline packs. Optional **LibreTranslate** sends message text to your configured server only when you explicitly choose **Translate online**. Original messages remain visible; translations are held in memory.
- **Durable outbox**: messages composed while disconnected can be queued in SQLite and retried after reconnection; queued messages survive restarts, subject to retry and age limits (emergency reports have separate retry rules)
- **Automatic resend**: a message that fails to deliver is resent up to 3 times (after 15 seconds, 1 minute, then 3 minutes); the bubble shows a countdown with **Cancel retry**, and the manual Resend button stays available afterwards
- **Long message chunking (Meshtastic / Reticulum)**: messages over the payload limit are auto-split into sequential `[N/T]`-prefixed chunks (word-boundary split, max 9 chunks). **MeshCore is single-packet**: each message is sent as one radio packet and longer text is blocked with an explanatory notice (busy repeaters drop split parts — see [Limitations](#limitations)). MeshCore MQTT-only connections are also guarded from sending when no RF path is available
- **Shared composer** (`ChatComposer`): drafts, mentions, protocol-aware length limits (chunking for Meshtastic / Reticulum; single-packet for MeshCore, see above), spellcheck, and emoji picker used by **Chat** and **MeshCore Rooms**; right‑click misspelling replacements (Electron spellchecker for both protocols)
- **F1–F12 macro bar**: twelve composer macros on channels, DMs, Rooms, and RRC (insert into the draft, or send when the box is empty); collapsed by default
- **Structured chat cards** (`ChatStructuredPayloads`): signal reports, RNCP control messages, and drone reports render as cards in the bubble instead of raw text
- **Emoji reactions / tapbacks**: Meshtastic — 12 quick-pick reactions plus compose emoji (native panel on macOS/Windows; `emoji-picker-element` on Linux); wire tapbacks decode payload UTF-8 glyphs (flags, ZWJ sequences, and legacy index 1–12). MeshCore — same picker UX; **default** outbound tapbacks and text replies use keyless companion wire `@[Display Name] …` (inbound keyed `@[Name#key]`, Open `r:HASH:INDEX`, and `g:GIFID` also parsed). Optional **MeshCore Open compatibility** under **Device → Radio → MeshCore Open wire (experimental)** enables keyed replies, `r:` reactions, and Giphy GIF send — see [docs/meshcore-meshtastic-parity.md](docs/meshcore-meshtastic-parity.md#meshcore-emoji-reactions-tapbacks); reply-to-message with quoted preview in bubble (including room BBS posts)
- **System tray**: docked/minimized on macOS and Windows shows an unread indicator when chat or MeshCore **Rooms** traffic arrives while the window is in the background
- **`@[Display Name]` tokens** (Meshtastic / MeshCore reply, tapback, path, and inline-reference syntax) render as compact inline labels in the bubble instead of raw brackets; see [docs/meshcore-meshtastic-parity.md](docs/meshcore-meshtastic-parity.md#chat-mention-tokens)
- Unread message divider that persists across restarts; auto-scrolls on tab switch
- Direct messages (DMs) to individual nodes; **DM info header** shows battery, last heard, and SNR for the peer
- **Draft persistence**: unsent message is saved per channel/DM and restored when you return
- **Copy message**: hover action copies message text to the clipboard
- **Sender filter**: click any message sender to filter the view to that sender; Escape clears
- **Jump to date**: scroll the chat to a specific calendar date
- **Link previews**: **HTTPS** links automatically fetch metadata via main-process IPC — Open Graph for pages, **YouTube oEmbed** for watch/shorts/youtu.be links, and **inline image embeds** for direct raster URLs (`.jpg`, `.png`, etc.). These requests can disclose your IP address and viewing time to remote servers; there is no click-to-load approval. Localhost, private IPs, and cleartext HTTP preview requests are blocked.
- **Sound notifications**: audio ping for new messages in non-active channels/DMs; global mute in the toolbar; **per-conversation mute** (bell on channel/DM tabs) stored per protocol. **App → Notifications → Notification tones** configures presets or short imported audio for channel, DM, reply/mention, each MECP severity, and ops alerts (link lost / battery low); MAYDAY/URGENT bypass mute (with a volume floor). See [notification-sounds.md](docs/notification-sounds.md)
- **Message starring**: star messages from the hover row; **Starred** view lists bookmarks across conversations (newest first, cap 200). Opening Starred does not mark the previous channel read, and the composer is hidden there
- **Weather view**: a toolbar toggle shows only weather posts (bot forecasts, °F/°C readings, JSON telemetry) in the selected channel; optionally **hide weather posts in channels** (hidden posts don't badge or beep), add an extra regex pattern, or **Mark as weather sender** from a sender's header. DMs are never filtered
- **Timestamp tooltip**: hover the short time label for full date and time
- **@mention autocomplete**: type `@` to open a node-name picker; Tab or Enter to insert; arrow keys to navigate
- **Export chat**: save the current channel or DM history as a `.txt` file via Save dialog
- **Global message search**: `Ctrl/Cmd+Shift+F` searches stored messages across enabled protocols and opens the conversation at the hit — see [Chat: Finding messages](docs/chat.md#finding-messages)
- **Unified inbox**: `Ctrl/Cmd+Shift+U` lists recent received messages across enabled protocols with protocol/text filters; copy, export, star, or delete locally — see [Chat: Unified inbox](docs/chat.md#unified-inbox)
- **Scheduled send**: presets (15 minutes, 1 hour, tomorrow 09:00) or a custom time; stored on this device and sent only while the app is running and the radio can send (MeshCore MQTT-only waits for RF) — see [Chat: Scheduled send](docs/chat.md#scheduled-send)
- **Scheduled Broadcasts**: up to twelve recurring one-packet messages to channels, MeshCore rooms, or RRC rooms (Chat → Broadcasts); timers run only while the app is open — see [Scheduled Broadcasts](docs/scheduled-broadcasts.md)
- **Conversation pin / archive**: pin conversations to the front of the chip list; archive to hide them — separate from message starring — see [Chat: Channels and conversations](docs/chat.md#channels-and-conversations)
- **Conversation search**: toolbar search filters the open conversation (Escape clears); use with jump-to-date for local navigation — see [Chat guide](docs/chat.md)

**Node Management**

- Node list with SNR, battery, GPS, **last heard** (any live RF packet—position, telemetry, traceroute, text—not only chat); **signal bars** appear only for direct (0-hop) RF neighbors; multi-hop and MQTT-only paths omit bars; SNR in traces and neighbor views uses **color-coded quality** (good / marginal / poor)
- **Cross-Protocol Signal Analyzer**: foreign LoRa traffic detection (MeshCore, Reticulum RNS, other Meshtastic, unknown) on the **Meshtastic** and **MeshCore** Diagnostics tabs and in node detail when RF rows are present; not shown on the Reticulum Diagnostics tab
- Distance filter, favorite/pin nodes, device role icons
- Node Detail Modal: DM, trace route with per-hop display, delete node, neighbor info, **Map Report** (Meshtastic), PaxCounter, Detection Sensor, **channel utilization** (Meshtastic), **export/share contact** (MeshCore), **node notes** (free-text, SQLite-persisted), **watch / notify** (OS desktop notification on online/offline transition)
- **Node Health Score**: composite 0–100 badge on each node row (signal 40 pts, recency 30 pts, load 20 pts, battery 10 pts); color-coded green / yellow / red with tooltip breakdown
- **Node export**: export the node list as topology JSON or CSV from NodeListPanel

**EMCOMM / Incident Command**

- **MECP** (Mesh Emergency Communication Protocol): structured emergency text (`MECP/<severity>/<codes> …`) on Meshtastic, MeshCore, MeshCom, and Reticulum (LXMF chat). Inbound reports alert with severity-specific tones, append to a durable audit log (`mecp-received.log`), and can optionally bridge Meshtastic↔MeshCore RF channels (**App → MECP RF rebroadcast**, default off). Chat compose is opt-in (**App → MECP → Show MECP button in Chat**, default off); when on, a red siren button sits in the composer next to Send. Chat channel and DM chips show a shield icon, colored by the highest severity, while unread MECP reports are waiting. Operator guide: [EMCOMM: MECP and Incident Command](docs/emcomm.md).
- **Incident** tab (always visible on all enabled protocols; pinned at the bottom of the rail next to **App** — rarely needed day-to-day, but the red badge counts every open row including drills so you still notice it): common operating picture for open MECP emergencies. Each row shows severity, sender, MECP codes, optional free text, ACK count, which protocols heard the report, and whether a distress **beacon** is active. Coordinates come from the report or the sender's last known position and can appear on the Map (**Layers → Emergency incidents**) for Meshtastic, MeshCore, **and Reticulum** (Reticulum Map uses the same incident overlay; MECP over LXMF chat still populates the Incident tab). **Acknowledge** sends R01 (or **Confirm** / B02 when a beacon is active). **Resolve** closes the row locally. If you sent the distress beacon, **Cancel beacon** also sends B03 ("I am OK") on that protocol and channel so other stations clear it. Broadcast ACKs are best-effort / network-heard — not read receipts. Drills are listed and badge the tab, but never alert. Operator guide: [EMCOMM: MECP and Incident Command](docs/emcomm.md).
- **Emergency outbox**: MECP / MAYDAY reports are queued as emergency priority and keep retrying until the network acknowledges them (no 24h age cutoff or attempt limit; a soft cap blocks, never deletes). **Stop retrying** cancels a stuck report
- **ACK honesty**: broadcast acknowledgements are **heard by the network** / best effort — not read receipts
- **Ops alerts** (App → Notifications): watched-node silence escalation, battery low (where telemetry exists), and unexpected link-down (never on manual disconnect or during reconnect)
- **Exports**: node list as topology JSON or CSV, Diagnostics rows as JSON, and the durable MECP audit log (App → MECP)

**Map & Position**

- Interactive map with node positions and your current location (device GPS → saved location → browser geolocation → IP-based city-level fallback); default **OpenStreetMap** basemap with optional **Dark (OpenStreetMap)** (styled locally) and **USGS Topo** (US only)
- **Offline maps**: basemap tiles are served through the privileged **`mesh-tiles:`** protocol and cached under app **userData** `tile-cache/` (~1 GiB LRU; viewed tiles cache automatically while online). With **USGS Topo** selected, use **Layers → Offline maps → Download current view** to pre-fetch a region (estimate + confirm; single-job size capped so downloads are not immediately evicted), or enable **Auto-cache**. OpenStreetMap permits ordinary viewed-tile caching, but not region downloads or prefetching. **Clear tile cache** is available for all basemaps. Uncached areas are blank offline; markers and trails still render from local/SQLite state — see [Maps guide](docs/maps.md) and [Troubleshooting — Map offline](docs/troubleshooting.md#map-tab-without-internet-offline--no-wan)
- **Custom map sources**: add a validated, user-confirmed XYZ tile URL (HTTPS public hosts only; caches tiles you view, up to 16 sources / 256 MiB per XYZ source) or import an MBTiles package for offline use; custom sources do not support USGS-style region download — see [Maps: Custom map sources](docs/maps.md#custom-map-sources)
- **Saved locations** (App tab, Diagnostics, or a startup strip): when the radio has no GPS, save named places this computer is used from (Home, EOC). Each launch asks "Still at …?" unless the location is marked "doesn't move". Coordinates can be pasted as decimal, degrees/minutes/seconds with N/S/E/W, MGRS, or a Google / Apple / OpenStreetMap share link. Only this session's radio GPS fix counts as device GPS (Meshtastic Position packets; MeshCore companion self-telemetry LPP GPS). MeshCore advert coordinates do not
- **Layers** control (Map tab, top right): switch basemap, toggle overlays (markers, movement trails, waypoints, diagnostic halos, open **incidents**, **MGRS grid**, **Sensors**, **Weather forecasts**, optional **Internet weather**, and **TAK units** from ATAK clients and the remote TAK server); basemap preference persists in SQLite and localStorage
- **Show on map** from the node list pin or node detail; switches to the Map tab and flies to that node
- **Position trail**: persisted path overlay (configurable 1 h – 7 days); survives restarts via SQLite; senders of open incidents keep their track through retention pruning until the incident is resolved; toggle and window size in App tab; wipe via Danger Zone
- **SAR tools**: MGRS grid overlay and a distance **measure** tool on the Map tab
- Auto-refresh at configurable intervals; manual static position entry; send your position back to your device
- **Reticulum Map tab** uses RMAP v4 discovery (opt-in heard interfaces), not Meshtastic/MeshCore node positions — plus the same **Emergency incidents** overlay when open MECP rows have coordinates (MECP over LXMF chat) — see [Reticulum Features](#reticulum-features)

**Telemetry**

- Battery voltage and signal quality charts (SNR/RSSI) in **Device → Telemetry**

---

### MeshCom Features

Developer / wire guide: [MeshCom development](docs/development/meshcom.md). **MeshCom (CM)** is the fourth RF stack — ICSSW MeshCom 4.0 callsign mesh. Opt in under **App → Protocols** (licensed amateur-radio notice on first enable). It shares the Chat / Contacts / Map / Connection / Diagnostics shell with Meshtastic and MeshCore; there is **no** MeshCom npm SDK (first-party codecs under `src/renderer/lib/meshcom/`).

- **Transports**: **EXTUDP** (UDP **1799**), **KISS/TCP** (TCP **8001**), **USB serial** (115200 console), and **BLE** (NUS phone framing via sidecar GATT session `gatt:meshcom`, same NUS UUID as MeshCore)
- **Identity**: soft-normalized callsigns; Chat `*` = ALL, groups = GRC ids, DM = channel `-1`
- **Radio tab**: first-class ICSSW `--` device commands (Display, GPS, Sensors, Identity, WiFi, Gateway, Bluetooth, …) over Serial/BLE; country Apply (`--setctry`); optional auto `--settime`
- **Telemetry / MHEARD / phone APRS**: device battery and weather from Serial/BLE/EXTUDP; BLE `@` APRS phone frames; MHEARD into Contacts
- **MQTT**: custom brokers only (own settings + profile list — no Meshtastic/MeshCore network presets)
- **Host Signal**: Connection panel BLE RSSI is scan-seeded on CoreBluetooth (no live connected GATT RSSI on the LoRa btleplug path)
- **Not in MeshCom**: Rooms, MeshCore Repeaters RPC, Meshtastic channel-crypto / remote admin

Adding another protocol? See [adding-a-protocol.md](docs/development/adding-a-protocol.md).

---

### MeshCore Features

Operator guide: [MeshCore guide](docs/meshcore.md). MeshCore runs simultaneously alongside Meshtastic, MeshCom, and Reticulum. Use the protocol switcher at the top of the rail to bring MeshCore into view; the other sessions stay connected in the background. Panels are grouped into rail sections (Chat, Network, Map, RRC, Nomad on Reticulum, Monitor, Device, then Incident and App) and every panel is also in the Ctrl/Cmd+K launcher. **Meshtastic** shows **17** panels (including **Administration**, **Security**, **TAK**, **Incident** next to **App**, **Stats**, and **Sniffer**; no **Rooms** tab). **MeshCore** shows **18** panels (**TAK**, and **Incident** next to **App**; **Contacts** replaces **Nodes**, **Repeaters** replaces **Modules**, and **Rooms** is MeshCore-only; **Admin** shows key backup/restore and full device backup, **Security** shows crypto tools only). **MeshCom** uses the shared LoRa shell (Connection, Chat, Contacts, Map, Radio device commands, Diagnostics, Stats, Sniffer, RF, Graph, TAK, Incident, App) without Rooms / Repeaters. **Reticulum** shows **18** panels (Connection, Chat, **Games**, **Chat** (RRC section), **Hub** (RRC section), Nomad Network, **Remote**, Peers, **Map**, Network, Admin, **TAK**, **Incident**, App, Diagnostics, **Stats**, **Sniffer**, Topology). **Stats** and **Sniffer** are on all four protocols; **RF** and **Graph** are LoRa-only (Meshtastic, MeshCore, and MeshCom).

- **Transmit queue**: status-bar badge (with tooltip) when the connected radio reports outbound queue depth (STATS).
- **WADAMESH / meshcomod companion:** enter `ws://<device-ip>:8765` in the MeshCore TCP/IP host to use the full companion protocol over Wi-Fi WebSocket (pasted `http://…:8765` is normalized; `/term` console paths are rejected). A **WADAMESH device** card separates the app's Bluetooth / Wi-Fi companion link from the separate Wi-Fi web console, probes `/api/info` on the user-entered host, offers a one-click **Connect as MeshCore device (Wi-Fi companion)** action from that address, and opens enabled console tabs in a sandboxed window. A dedicated MeshCore **Terminal** tab adds a redacted command console (device-local Meshcomod DMs are kept out of Chat), MeshCore **Stats** adds windowed mesh observation analytics, and **Rep Check** batches one explicit trace per selected repeater.

**Contacts & Discovery**

- Contact list with advert-based positions, contact types (Chat, Repeater, Room, Sensor), and GPS coordinates persisted to SQLite; contacts seed from DB on reconnect as a fallback cache
- **Favorite / pin**: persisted per contact in SQLite (`meshcore_contacts.favorited`)
- **Contact groups**: protocol-neutral; create and manage groups from the **Contacts** tab toolbar (Meshtastic: **Nodes** tab); Meshtastic has built-in filters (**GPS**, **RF+MQTT**, **Router**); filter the list by group; **Room** contacts excluded from user groups by default
- **Import Contacts**: **Network → Contacts**: bulk **JSON nickname import** to pre-fill contact names (not on the Repeaters panel)
- **Refresh Contacts**: pull the full contact list from the device on demand
- **Show Public Keys**: toggle to display full public keys under contact names
- **Contact Auto-Add**: configure auto-add mode (on/off), overwrite existing, max hops; apply settings to device
- **Clear All Contacts**: destructive action with confirmation (**Radio → Contact management**)
- **Send Advert**: broadcast your node's presence (flood advert) to the mesh with loading state and toast feedback. The header **Flood Advert** is a split button; its chevron opens **Zero-hop Advert**, which reaches only radios in direct range
- **Auto-offload when full** (Radio tab, contact settings): moves contacts from the radio to the app database when the contact table is nearly full (based on the radio-reported table size), when the radio reports it is full, rejects a contact as full, or evicts one under overwrite-oldest. It first counts the contacts on the radio and does nothing when the table is not full. Favorites (starred in the app, or marked as favorite on the radio) stay on the radio
- **Manual Contact Approval**: toggle between auto-add (contacts appear automatically when heard) and manual-add (new contacts require approval before appearing); preference is persisted and re-applied on reconnect

**Messaging**

- Channel messaging and **direct messages (DMs)** with delivery ACK tracking (`expectedAckCrc`) and failure timeout; a DM shows delivered only after the hop ACK arrives (channel sends are marked sent when the companion accepts them); **DM threads can be closed** from the chat UI
- **Remove or clear a channel from Chat**: right-click a channel chip (or use the menu key / Shift+F10) for **Remove channel** and **Clear messages**; the + channel dialog also has a remove button per channel. Public (slot 0) can be cleared but not removed. Both confirm first and do nothing if a different radio is connected by then
- **Transport badges** on received messages; **RF**, **MQTT**, or **both** (persisted as `received_via` in `meshcore_messages`); MQTT JSON chat can receive broker traffic when RF is down; outgoing messages queue until an RF radio connects
- **Inbound dedup** (`meshcoreStoreDedup.ts`): merges duplicate RF/MQTT echoes, companion TX echoes, and tapback self-echoes so chat and Rooms stay readable
- **MeshCore Open GIFs**: inbound `g:GIFID` (and Giphy URLs) load and render inline automatically, making requests to Giphy that can disclose your IP address and viewing time; outbound send via Radio **MeshCore Open compatibility** toggle (paste URL/ID or **GIF** composer button) — see [parity doc](docs/meshcore-meshtastic-parity.md#meshcore-open-gif-wire-ggifid)
- Incoming push events: periodic advert (0x80), path update (0x81), send confirmed (0x82), message waiting (0x83), new contact (0x8A), incoming DM (7), incoming channel message (8)
- All messages and contacts persisted to SQLite (`meshcore_messages`, `meshcore_contacts` tables)

**Room servers (BBS)** — **Rooms** tab (RF only; not MQTT)

- Login to room-server contacts; **blank** guest password for read-only when allowed; **`"hello"`** as the default read/write guest password; **Continue read-only** also sends blank
- Post plain UTF-8 after login; inbound **SignedPlain** pushes show author prefix stripped in the UI
- **Remember password**, **Auto-sync** (periodic re-login while connected, minimum 60 minutes per room), per-room unread badges (**Rooms** tab in the Chat section; separate from **Chat** badges)
- Room admin CLI / ACL setperm on the **Repeaters** tab (room rows); Rooms Members still call `get acl` via the same CLI path. Session/login queue and path sync in `meshcoreRoom*.ts` — see [docs/meshcore-meshtastic-parity.md](docs/meshcore-meshtastic-parity.md#meshcore-room-servers) and [Troubleshooting](docs/troubleshooting-meshcore.md#meshcore-room-server-login-posts-and-windows-10)

**Diagnostics & Remote Queries**

- **Trace route** (`tracePath`): per-hop SNR display; each intermediate hop's SNR is reported individually, unlike Meshtastic's hop-count-only trace
- **Repeater Status**: on-demand query of noise floor, last RSSI/SNR, packet counts, air time, uptime, TX queue, error events, and duplicate counts; available for any contact
- **Remote Telemetry**: pull CayenneLPP-encoded environment data (temperature, humidity, barometric pressure, voltage, GPS) from any contact via `getTelemetry`; results shown inline in the node detail modal with fetch timestamp
- **Neighbor Info**: query a Repeater or Room node's neighbor list via paged binary `GetNeighbours` (request page size 50; firmware may return fewer rows); shows each neighbor's name (resolved from contacts or hex prefix), how recently it was heard, and color-coded SNR; **Load more** continues from the listed count when the total is higher

**Repeaters**

- **Repeaters panel** (MeshCore-only tab): list **repeaters and room servers** (All / Repeaters / Rooms filter) with on-demand status (noise floor, RSSI/SNR, packet counts, air time, uptime, TX queue); **Path** column shows a per-hop SNR sparkline from the last trace (last trace/path hop data is also stored in local SQLite so sparklines can survive app restarts); per-row **Neighbors** expands an inline neighbor list (same query as node detail, including **Load more**); room rows add **Open room** (jump to Rooms) plus room CLI pills (`get acl`, `allow.read.only`, ACL setperm)
- **Per-node admin passwords**: optional **Remember** saves credentials per repeater/room using OS-protected storage when available, with a local compatibility copy when OS key storage is unavailable; collapsible **Saved passwords** sidebar section with per-node Forget
- **Waiting-message drain**: status-bar indicator (queued backlog and active sync on any protocol tab; **paused/deferred** state only on the MeshCore tab) during serial companion backlog drain; **Sync now** for manual catch-up
- **Repeater CLI**: per-repeater expandable **CLI** interface; command input with Enter to send, scrollable command/response history, Up/Down arrow history navigation, quick-command bar (get name, get radio, neighbors, version, clock, clock sync, clear stats, advert, board, …) plus a **Radio** row of MeshCore v1.17+ settings (RX gain, FEM RX/TX gain, CAD, …), flood vs. auto (saved path) routing toggle; responses are correlated to commands via 2-character hex prefix tokens; configurable retries with dynamic timeout; **auto Ping** before the first multi-hop CLI command when no trace exists this session (info toast while establishing route); **destructive-command confirm** modal for reboot/erase/factory-reset patterns
- **Remote session authentication (optional)**: Password may be required for **CLI** and some **telemetry** paths when firmware ACL demands it. **Status** and **Neighbors** use pubkey-framed companion commands and typically work without login on direct (0-hop) repeaters; the auth modal offers “Continue without password.” Saved passwords persist when **Remember** is checked. Admin RPCs share a serialized companion queue — expect up to ~2 minutes blocked while a ping or multi-hop request runs. Status/Telemetry/Neighbors toast when the radio is disconnected.
- **Device actions**: **Reboot** lives in **Device → Administration**; **Send Advert** and **Sync Clock** live in the Radio panel Device Actions section (distinct from the Repeater CLI **`clock sync`** quick pill)
- **Per-repeater removal**: two-click confirm button on each row; removes from in-memory state and deletes from the SQLite contacts DB
- **Clear All Repeaters**: Danger Zone entry in the App tab that deletes all Repeater-type contacts (contact_type = 2) from the DB while leaving Chat and Room contacts intact

**Radio Parameters**

- Frequency (MHz), bandwidth, spreading factor, coding rate, and TX power; synced from device `selfInfo` and applied live via the Radio tab
- **Channel display and edit**: view and edit channel list from the device in the Radio tab; **Import Config JSON** (MeshCore) applies name and radio settings to the device and reports what was applied vs. not supported

**Battery & Signal Telemetry**

- Battery voltage from device `selfInfo`; per-packet signal telemetry (SNR/RSSI) from RF event 0x88; visible in **Device → Telemetry**
- **Environment charts** (temperature, humidity, barometric pressure, etc.) in **Device → Telemetry** when pulled or pushed Cayenne LPP data is available; same panel as Meshtastic environment telemetry
- **Raw Packet Log** (**Sniffer** tab): virtualized log (ring-buffer capped at **2,500** entries per protocol) with **sortable columns**, **relative timestamps**, **quick-filter chips**, and expandable hex. **MeshCore:** on-air **path hash chains**, hop count, route-type color bars, device-type icons, ping/trace from row actions; **Meshtastic:** transport badges (RF/MQTT), collapsed hop count; **Reticulum:** sidecar wire packets via WebSocket/`GET /api/v1/packets` (see [docs/reticulum.md](docs/reticulum.md)); filter by type, name, or hex; **Clear** resets the buffer

**Device Control**

- **Administration** tab: **Reboot** when connected (Meshtastic also gets shutdown, factory reset, NodeDB reset, reboot-to-OTA, and enter DFU on the same tab)
- **Device firmware flash** (Meshtastic and MeshCore): USB flash with board detection, image/board/version/checksum validation, explicit acknowledgement, preflight blockers, ESP32 and nRF52 DFU, and a backup reminder — see [Firmware and device maintenance](docs/firmware.md). Reticulum RNode flashing is separate under Admin — see [Reticulum Admin (RNode flasher)](docs/reticulum.md#admin-rnode-flasher)
- **MeshCore power off** is available in **Radio → Companion device settings → Power** on companion protocol 14+ (firmware 1.18+). Meshtastic-style factory reset, NodeDB reset, reboot-to-OTA, and DFU actions are not exposed for MeshCore

**Transport Notes**

- BLE: waits for sidecar GATT session connect before issuing commands; includes nudge timeout for stuck `deviceQuery` on some devices. On **Windows**, the app checks the pairing state and pairs the radio itself when needed (it asks for the PIN shown on the MeshCore radio; Meshtastic prefills `123456`); if pairing is stuck, use **Remove & Re-pair Device**. Pairing only in Windows Settings is no longer required and can leave some radios half-paired. A **second connect attempt** may run automatically after some transient GATT discovery or handshake timeouts.
- Serial: auto-reconnects on startup using a saved port signature so reconnect targets the same physical device when possible
- TCP: connects to MeshCore companion radio; default port **5000**, configurable per connection
- **MQTT (JSON v1):** The Connection tab MQTT card includes a **Network Preset** picker (order: **LetsMesh**, **MeshMapper**, **Colorado Mesh**, **Waev**, **Meshat.se**, **MeshCore.CA**, **EastMesh**, **Ripple Networks**, **Custom**). New installs default to **LetsMesh** (WebSocket on port 443; broker auth uses `@michaelhart/meshcore-decoder`'s `createAuthToken`; MQTT username `v1_<64-hex public key>`, password token with JWT `aud` matching the **MQTT server hostname**; optional **Observer**, off by default, reports heard packets and the radio's status to up to eight analyzers; manual feeds under **Advanced** send heard packets to other brokers; see [docs/letsmesh-mqtt-auth.md](docs/letsmesh-mqtt-auth.md)). **LetsMesh**, **MeshMapper**, **Waev**, **Meshat.se**, **MeshCore.CA**, and **EastMesh** share that device-signing JWT flow (WebSocket path `/ws` for LetsMesh/MeshMapper, `/mqtt` for Waev/Meshat.se/MeshCore.CA/EastMesh; **MeshCore.CA** adds a Primary/Backup broker toggle). **Colorado Mesh** is regional (Colorado residents only; WebSocket on port 443; confirm dialog on select; existing Colorado users get a one-time stay-or-switch prompt). IATA-scoped brokers require an **Area IATA** pick (`meshcore/{IATA}` or explicit `test`) — presets do not default to DEN or test. **Ripple Networks** (TLS on port 8883, topic prefix `meshcore`, shared credentials, insecure TLS confirm) and **Custom** remain available for other brokers.

---

### Reticulum Features

Reticulum is the third protocol (yellow **RN** on the rail switcher). The stack runs in an **AGPL-3.0-or-later Rust sidecar** (`mesh-client-reticulum`) spawned by Electron main; the GPL-3.0-or-later renderer talks to it through `electronAPI.reticulum` (HTTP/WS proxy). Chat history and LXMF contacts persist in SQLite.

**Ratspeak-compatible stack.** Primary interop target is [Ratspeak](https://github.com/ratspeak/Ratspeak) peers on [rsReticulum](https://github.com/ratspeak/rsReticulum) / [rsLXMF](https://github.com/ratspeak/rsLXMF), with sibling crates for the same surfaces Ratspeak ships:

| Surface                      | Sibling / library                                   | mesh-client UI                  |
| ---------------------------- | --------------------------------------------------- | ------------------------------- |
| LXMF DMs, paper, propagation | rsLXMF                                              | Chat, Network                   |
| Nomad pages                  | [rsNomad](https://github.com/Colorado-Mesh/rsNomad) | Nomad Network                   |
| Live voice                   | [rsLXST](https://github.com/ratspeak/rsLXST)        | Call on Peers / Chat DM         |
| Games (TTT / Chess / FIAR)   | [lrgp-rs](https://github.com/ratspeak/lrgp-rs)      | **Games** tab + Challenge       |
| Relay chat / Remote          | rsReticulum + sidecar                               | **RRC**, **Remote** (rnsh/rncp) |

Architecture and API: [docs/reticulum.md](docs/reticulum.md). Games wire parity: [docs/reticulum-games-parity.md](docs/reticulum-games-parity.md).

**Stack & interfaces (Connection tab)**

- **Start stack** / **Stop stack**, **Auto-start** (quitting lives in the header's red **Disconnect & Quit**, at the top right of every screen)
- **Interfaces** CRUD: TCP client, **I2P**, Auto (discovery), and other [supported interface types](docs/reticulum.md#interface-management-connection-tab); RNode over USB serial, **Bluetooth** (`ble://…`), or **Wi‑Fi** (`tcp://host:7633`); **Add default backbones** regional hub picker
- Config **audit/repair** for ghost TCP rows, unreachable hubs, and RF preset mismatches (Diagnostics + inline hints)

**Network & identity (Network tab)**

- Generate or import LXMF identity (mnemonic); Ratspeak `.rsi` PIN backup and official raw identity file export/import; optional **identity vault**; import/export rnsd-style config from standard system paths
- Stack settings (`enable_transport`, `share_instance`, log level), announce interval, **Clear announces**, **RMAP v4 discovery** publish controls
- **Propagation nodes** (Network tab): **Propagation mode** Off (default) / Auto / Manual, Preferred node for offline DMs, per-node sync, optional **local propagation inbox** / Advanced PN hosting policy

**Messaging (Chat + encrypted paper + RRC)**

- **Chat tab:** **DM-only** LXMF text, reactions, Ogg/Opus voice memos, and **native outbound attachments** (up to 4 files totalling ~240 KiB, or one PNG/JPEG/WebP/GIF photo within the LXMF field limit; larger peer files use Remote rncp). Inbound attachment labels and **cached raster images** under `reticulum/attachments/` display inline. See [Chat guide](docs/chat.md) and [Reticulum Chat (LXMF)](docs/reticulum.md#chat-lxmf).
- **Encrypted paper (Ratspeak / LXMF paper):** Chat DM **Share as paper** encrypts offline to a QR / `lxm://` URI with **no network send** (Completes immediately, **Paper** delivery badge); **Scan paper** (Chat or Network **Scan / import**) decrypts into the local inbox when the identity matches. OS `lxm://` paper deep links ingest without a confirm prompt; contact / MeshCore imports still confirm
- **LXST voice Call** on DM headers and Peers rows — live telephony over rsLXST (not an LXMF voice-note clip)
- **Chat tab (RRC section):** multi-hub relay chat (rooms, nicklists, slash commands, favourites, auto-join, reconnect; up to 8 hubs); @mentions badge Chat + the Reticulum rail switcher
- **Hub tab (RRC section):** host a local RRC hub with a dedicated persistent identity, full rrcd parity (rooms/modes/operators/bans/invites, commands, resources, limits, announce, stats) and live hosting controls
- **Remote tab:** **rnsh** interactive shell sessions and **rncp** file transfer (send / receive / fetch), saved addresses and inbound-policy controls; Chat DM send-file convenience (distinct from Meshtastic remote admin)
- **Delivery:** **Direct** when the destination is in the path table; on failure, propagation-mode-aware fallback can use preferred/configured remotes, Auto-discovered propagation nodes, and the local inbox. **Off** disables propagation fallback. See [propagation controls](docs/reticulum.md#network-tab). Remote PN Completes show **Stored at propagation node** (`delivered`); local-prop Completes as local inbox (`stored_locally`) — neither is recipient Delivered

**Games (LRGP)**

- **Games** tab (Reticulum-only): **Tic-Tac-Toe**, **Chess**, and **Four in a Row** over [LRGP](https://github.com/ratspeak/lrgp-rs), wire-compatible with Ratspeak — challenge, accept, play, draw/resign, session list + unread badge (sidebar; folded into the rail protocol switcher total with LXMF Chat and RRC)
- **Challenge** from Peers rows and Chat DM headers; deep links `lrgp:<session>` and `lxm://game/<id>` open the Games tab to that session
- See [Games parity checklist](docs/reticulum-games-parity.md) for command/UI interop status vs Ratspeak

**Peers, topology, Nomad Network, Map**

- **Peers** tab: RNS path-table peers, messaged **History**, saved **Contacts**, and **Favorites** (sub-tabs); LXMFace avatars; virtualized large lists, path probe, **LXST Call**, **LRGP Challenge**, and peer detail modal (Save as contact is manual — messaging alone does not add Contacts)
- **Map** tab: local RMAP v4 discovery map (Leaflet + OSM basemaps; heard opt-in interfaces with GPS; interface-type filters; reachable vs heard-only sidebar list; publish via Network + Connection); **Global map** link to [rmap.world](https://rmap.world/) — no position trails or waypoints (contrast with Meshtastic/MeshCore Map)
- **Topology** tab: best-effort graph from the RNS path table (next-hop edges, force layout)
- **Nomad Network** tab: collapsible favourites/announces list (default **Favourites** sub-tab); **My Pages** hosts a static Nomad site (rsNomad `nomad-core`) — **Choose folder** for a watched site root (e.g. sibling `nomad-page` with `pages/*.mu`) or pages directory, set a display name, Start serving (off by default; auto-restores when the stack comes back up); in-app Micron page editor and per-page **Access** (`.allowed`) lists. Browsing is anonymous by default; a per-node fingerprint toggle opts in to identifying yourself to that site (see [Nomad identify](docs/reticulum.md#nomad-identify-to-this-site)). Micron browser with fit-width default + open-width toggle; panel lazy-mounts after first visit

**Deep links & QR**

- Registered OS scheme **`lxm://`** (identity / contact / paper / game); Columba-compatible **`lxma://`** contact+key when pasting or opening; MeshCore `meshcore://` ingest when pasted/opened (not OS-registered)
- Network **Scan / import** and Chat paper controls share one ingest path (`handleReticulumQrIngest`)

**Admin & hardware**

- **RNode firmware flasher** (Web Serial): nRF52 DFU, ESP32 (`esptool-js`), EEPROM provision, optional Wi‑Fi station/AP provisioning
- Stack **factory reset** (danger zone)

**Diagnostics**

- Reticulum-native interface, path, and LXMF health rows — **not** Meshtastic Hop Goblins or MeshCore repeater noise-floor findings
- LoRa routing/RF findings from other protocols are **hidden** on the Reticulum tab (`filterDiagnosticRowsForProtocol`)

**Transport notes**

- No Meshtastic/MeshCore-style MQTT `ConnectionDriver` path; connect by starting the sidecar, then enabling interfaces
- **BLE coexistence:** Meshtastic, MeshCore, MeshCom, and Reticulum run Bluetooth in the same sidecar process and can use **different devices** concurrently. The app checks configured device ownership and serializes scans requested through the app; Reticulum's background discovery and reconnect run separately. See [BLE coexistence](docs/development/ble-serial.md#multi-protocol-ble-coexistence-incl-reticulum).
- Packaged builds bundle `mesh-client-reticulum` beside the Electron app; dev builds: `pnpm run reticulum:sidecar:build` — see [development-environment.md](docs/development-environment.md#reticulum-sidecar-optional)

<!-- docs-site:features:end -->

---

## Limitations

<!-- docs-site:limitations:start -->

- **MQTT → RF (Meshtastic)**: Downlink uses the firmware **MQTT module** (`proxy_to_client_enabled` on BLE/USB) and per-channel **downlink enabled** on the Radio tab — not legacy app `sendText` relay. mesh-client bridges `MqttClientProxyMessage` between broker and radio when proxy is active.
- **MQTT → RF (MeshCore JSON)**: Not supported; MeshCore MQTT is chat ingest only.
- **Meshtastic - PKC remote admin**: Configure-node-over-MQTT is not supported; a connected local RF radio is required to reach remote nodes (firmware 2.5+).
- **MeshCore - MQTT (JSON v1)**: The Connection tab can connect to an MQTT broker in MeshCore mode using a small JSON chat envelope (see [docs/meshcore-meshtastic-parity.md](docs/meshcore-meshtastic-parity.md)). This is separate from Meshtastic's protobuf MQTT pipeline.
- **Breaking change — MeshCore single-packet messages (no multi-part / multi-split)**: mesh-client **no longer** auto-splits outbound MeshCore chat, DM, or room messages into numbered `[i/N]` packets. Each send is one radio packet (max ~130-160 characters depending on context and sender name); longer text is **blocked** with an explanatory notice in the composer. On a busy mesh, repeaters routinely drop some split parts, so recipients previously got silently incomplete messages. **Migration:** shorten long messages, or send them as a few separate shorter messages. A non-blocking advisory also appears if you send faster than the mesh can relay (~5s). Upstream: [meshcore-dev/MeshCore#1502](https://github.com/meshcore-dev/MeshCore/issues/1502), [#2820](https://github.com/meshcore-dev/MeshCore/issues/2820), [#3053](https://github.com/meshcore-dev/MeshCore/issues/3053). Inbound multi-part from other clients is still merged for display. Meshtastic multi-split (up to 9 parts) is unchanged.
- **MeshCore - partial routing diagnostics**: MeshCore supports `route_flapping` / `path_instability` (PathUpdated events) and `weak_link` (when `hasPerHopSnr` and a trace is completed). Distance-based `hop_goblin` / close-in `bad_route` are Meshtastic-only (`hasDistanceBasedHopAnomalies`). Full hop-anomaly detection and Meshtastic-style LocalStats RF findings require Meshtastic packets; MeshCore provides its own RF findings (Elevated Noise Floor, High Companion TX Queue) from companion packet-stats RPC. **Foreign LoRa** tables render on Meshtastic and MeshCore when a listener is connected.
- **MeshCore - channel editing**: Can add/edit/delete channels (name + PSK) via the Radio tab, but does not expose Meshtastic-style full protobuf config. Radio parameters (frequency, bandwidth, spreading factor, coding rate, TX power) can be set via the Radio tab.
- **MeshCore - remote telemetry availability**: `getTelemetry` requires the remote node to have environment sensors. A timeout is returned if the node has no sensor data.
- **MeshCore - neighbor info availability**: `getNeighbours` is offered for Repeater and Room contacts with compatible firmware (v1.9.0+). The button is hidden for Chat contacts.
- **MeshCore - Trace Route / Ping trace**: Remote nodes typically respond only if they have **your** node as a contact. One-way or foreign heard nodes may lead to a client-side timeout; multi-hop paths without synced outPath bytes trigger **passive** PathUpdated wait + contact refresh (**15s + 5s × hops**, capped at **45s**), then for **2+ hops** up to **two** flood-advert priming rounds before `SendTracePath`. **1-hop** targets may use a synthesized `[relayPrefix, destPrefix]` path when a direct 0-hop repeater is known. If priming and synthesis still fail, ping may fast-fail with **No route from radio yet** instead of waiting the full trace timeout. See [Troubleshooting; MeshCore: Trace Route or Ping trace times out](docs/troubleshooting-meshcore.md#meshcore-trace-route-or-ping-trace-times-out).
- **MeshCore - contact type labels**: MeshCore reports a numeric `type` field (0 = None, 1 = Chat, 2 = Repeater, 3 = Room, 4 = Sensor); displayed in the hw_model field in the node list.
- **MeshCore - Admin key backup (partial)**: Meshtastic-style PKI admin is not on MeshCore firmware; **Admin** shows per-node **key backup / restore** plus full device backup, while **Security** keeps sign and export/import only. LetsMesh MQTT uses a separate **active identity cache** (`mesh-client:meshcoreIdentity`); per-node archives do not overwrite each other — see [Key backup and cryptography](docs/key-backup-and-crypto.md).
- **Map tiles; OpenStreetMap Referer requirement**: Packaged desktop builds use the stable local `mesh-client://renderer` origin. The main-process `mesh-tiles:` handler supplies an identifying User-Agent and HTTP `Referer` header when fetching OpenStreetMap tiles to comply with the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). If you point the app at a different tile server, ensure its usage policy permits this client.
- **Reticulum — no LoRa companion parity**: Reticulum does not use Meshtastic/MeshCore `ConnectionDriver`, MQTT hybrid, channel pills, Rooms BBS, or Hop Goblins diagnostics. The **Chat** tab is **DM-only** (text, reactions, voice memos); hub room chat lives on the **Chat** (RRC section) tab; **Hub** (RRC section) hosts a local hub. Interface add/edit/delete updates config on disk — **restart the stack** after changes under `rns-stack`.
- **Reticulum — sidecar license**: The spawned `mesh-client-reticulum` binary is **AGPL-3.0-or-later** (separate process from the GPL-3.0-or-later Electron shell). See [docs/reticulum.md](docs/reticulum.md) and [docs/credits.md](docs/credits.md#bundled-binaries). Flatpak AppStream `metadata_license` remains MIT (metadata file only); `project_license` is GPL-3.0-or-later.
- **Graph / Topology visible-node cap**: Meshtastic and MeshCore **Graph** and Reticulum **Topology** render at most **400** nodes after hop filters (force-layout budget). Numeric **Max hops** is applied even when Show distant is off. Unknown hops are omitted unless Max hops is **All hops** and Show distant is on (they are not 1-hop neighbors). The nearby hop ceiling (Mesh hops > 1, Reticulum hops > 2) applies only when Max hops is **All hops**. Reticulum Topology can also filter **RF only** (RNode / KISS / BLE; hides TCP/I2P/Auto). Reticulum path-table ingest is a separate layer (renderer feed **800**, sidecar **2,000**).
- **Reticulum — propagation required for offline peers**: LXMF send fails with `no_propagation_node` when no direct path or eligible propagation candidate exists. **Off** disables propagation fallback; Auto can include discovered nodes. Candidate order considers the preferred node, configuration, path medium and hops, and the local inbox. Local inbox Completes (`stored_locally`) are not recipient delivery. See [propagation controls](docs/reticulum.md#network-tab) for policy details.

<!-- docs-site:limitations:end -->

---

## Quick Start

<!-- docs-site:install:start -->

### System requirements

| Platform    | Minimum                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| **macOS**   | **13 Ventura** or later (Monterey is not supported)                                 |
| **Windows** | Windows 10 version **1809+** or Windows 11 (x64 and arm64 installers or `.zip`)     |
| **Linux**   | x86_64 or aarch64; portable `.zip`, AppImage, `.deb`, `.rpm`, Flatpak, or Nix flake |

**Pre-built binaries** for **macOS**, **Linux**, and **Windows** are available in the [GitHub Releases](https://github.com/Colorado-Mesh/mesh-client/releases) area. Download the installer or archive for your platform; no Node.js or build tools required. To check signatures and build provenance, see [Verify a release](docs/verifying-releases.md).

- **Windows (Intel/AMD x64):** `Mesh-client-Setup-{version}.exe`
- **Windows 11 on ARM (Snapdragon, etc.):** `Mesh-client-Setup-{version}-arm64.exe` — do not use the x64 installer on native ARM hardware.
- **Windows without installing:** `Mesh-client-{version}-win-x64.zip` and `Mesh-client-{version}-win-arm64.zip`. Extract the whole archive, then run `Mesh-client.exe` inside the extracted folder. The app still checks for updates and offers **View Release**. To update, quit the app, extract the new zip, and replace the old folder's contents at the same path. Your data stays in `%APPDATA%` and is shared with an installed copy. Shortcuts and `lxm://` links point at the extracted folder. If you move to a different path, update your shortcuts, including any you added to the Windows Startup folder (`shell:startup`), and start the moved copy once so `lxm://` links follow it. Use the installer for in-app auto-update.

**Linux downloads** from GitHub Releases:

- **Portable extractable archives:** `Mesh-client-{version}-linux-x64.zip` and `Mesh-client-{version}-linux-arm64.zip`. Unzip, then run the `mesh-client` launcher inside the extracted folder. These archives are the normal extractable packages for both architectures.
- **AppImage** is the no-install runner (`Mesh-client-{version}.AppImage` for x86_64, `Mesh-client-{version}-arm64.AppImage` for aarch64). Make it executable with `chmod +x` before launching. The in-app updater uses the AppImage.
- **Distro packages:** `mesh-client_{version}_amd64.deb` / `mesh-client_{version}_arm64.deb`, and `mesh-client-{version}.x86_64.rpm` / `mesh-client-{version}.aarch64.rpm`. Install with the distro package manager.

Opening a Linux `.rpm` with a Windows archive tool can show nested archives and leftover bytes after the payload. That is the RPM container format (lead, signature, then compressed cpio), not a corrupt or extra-payload official package. `.deb`, `.rpm`, and AppImage are not Windows installers.

**Flatpak** bundles (`org.coloradomesh.MeshClient.flatpak-x86_64.flatpak` and `org.coloradomesh.MeshClient.flatpak-aarch64.flatpak`) are published on each version tag for Flatpak-enabled Linux:

```bash
flatpak install --user ./org.coloradomesh.MeshClient.flatpak-x86_64.flatpak # or -aarch64
flatpak run org.coloradomesh.MeshClient
```

VMware guests and other GPU edge cases: [Flatpak troubleshooting](docs/troubleshooting.md#flatpak-vmwgfx-driver-missing-vmware-on-macos).

**Arch Linux (AUR, third-party):** community package [`mesh-client`](https://aur.archlinux.org/packages/mesh-client) (maintainer `victorix`) — **not** maintained by Colorado Mesh. Prefer [GitHub Releases](https://github.com/Colorado-Mesh/mesh-client/releases) portable `.zip` / AppImage / `.deb` / `.rpm` / Flatpak for official builds. Report packaging issues on the AUR package page; report app bugs on GitHub.

```bash
yay -S mesh-client # or: paru -S mesh-client
```

**Nix (NixOS, other Linux, Apple-silicon macOS):** the repo root ships a `flake.nix` that builds the app and the Reticulum sidecar from source for `x86_64-linux`, `aarch64-linux`, and `aarch64-darwin` (Intel Macs are not supported). This is the easiest route on NixOS, where the prebuilt Electron binaries do not run. It is a source build, not a signed release artifact, so the first run compiles everything locally and can take a while.

```bash
nix run github:Colorado-Mesh/mesh-client               # build and launch
nix build github:Colorado-Mesh/mesh-client#mesh-client # or from a clone: nix run / nix build
```

Install Nix using the [Determinate installation guide](https://docs.determinate.systems/) if you do not have it. Flake developer shells: [Development Guide — Nix](docs/development-environment.md#nix-nixos-and-macos).

**macOS (release download):**

- Requires **macOS 13 Ventura** or later.
- **Apple Silicon (M1/M2/M3/…):** download the **arm64 `.dmg`**, open it, and drag **Mesh-client** to **Applications**.
- **Intel Mac:** download the **x64 `.dmg`** (file name includes `x64`, or has no `arm64` suffix), open it, and drag **Mesh-client** to **Applications**.
- If you use the **`.zip`** instead: extract with **[Keka](https://www.keka.io/en/)** or `ditto -xk` — **do not use 7-Zip** (or Finder Archive Utility). Those tools flatten macOS framework symlinks and can cause a launch crash: `Library not loaded: Squirrel.framework`.
- **Official [GitHub Releases](https://github.com/Colorado-Mesh/mesh-client/releases) (v5.22.0+):** macOS builds are **Developer ID signed and notarized**. Drag to **Applications** and open normally — you should **not** need `xattr` or Right-click → Open.
- **Unsigned local or fork builds** (`pnpm run dist:mac` without signing secrets, CI artifacts from forks): Gatekeeper may show **"Mesh-client" is damaged and can't be opened** (or **File is damaged and cannot be opened**), especially on **Apple silicon**. That is quarantine on unsigned downloads, not a corrupt file.

If the app is blocked:

1. Open **System Settings → Privacy & Security** and scroll to the bottom. If you see "Mesh-client was blocked from use", click **Allow** to run the app.
2. For **unsigned** builds only — if you don't see the Mesh-client entry in Privacy & Security, or the app still won't open after clicking Allow — remove the quarantine attribute:

```bash
xattr -r -d com.apple.quarantine /Applications/Mesh-client.app
```

After running `xattr`, check Privacy & Security again (scroll to the bottom); the entry should now appear with an **Allow** button.

See [Troubleshooting; macOS: File is damaged…](docs/troubleshooting.md#macos-file-is-damaged-and-cannot-be-opened), [macOS: Library not loaded: Squirrel.framework…](docs/troubleshooting.md#macos-library-not-loaded-squirrelframework-after-zip-extract), and [this explanation for a similar Electron app](https://github.com/jeffvli/feishin/issues/104#issuecomment-1553914730).

**Building from source / development setup:** see [docs/development-environment.md](docs/development-environment.md) for complete shared requirements, clone/install steps, test harness setup, and detailed macOS/Windows/Linux instructions.

<!-- docs-site:install:end -->

---

## Run Locally

**Prerequisites:** [Node.js 24.15.0+](https://nodejs.org/) (to satisfy the locked dependencies) and the [pnpm version pinned in `package.json`](package.json) (currently **12.31.0**). Use Corepack, or `npm i -g pnpm@12.31.0`; Node 25+ needs Corepack installed separately if you choose that route. After a pnpm major bump, `pnpm install` / `pnpm run dev` print upgrade instructions if your local pnpm is too old.

```bash
git clone https://github.com/Colorado-Mesh/mesh-client
cd mesh-client
node scripts/check-environment.mjs # follow the setup hints before installing
pnpm install --frozen-lockfile
pnpm run check:environment
pnpm run dev
```

For OS-specific steps; BLE permissions on macOS, serial port group on Linux, Visual Studio Build Tools on Windows; see [docs/development-environment.md](docs/development-environment.md).

---

## Usage

### Choosing a Protocol

All four protocols can run at the same time. Use the **MT / MC / CM / RN** protocol switcher at the top of the rail to bring the desired view into focus; the other sessions remain connected in the background. Meshtastic, MeshCore, and MeshCom each store last-connection settings and auto-reconnect on startup (enable MeshCom under App → Protocols first); Reticulum can **Auto-start** the sidecar from the Connection tab.

### Connecting Your Device

**Meshtastic:**

1. Power on your Meshtastic device
2. Put it in Bluetooth pairing mode (if connecting via BLE)
3. Open Mesh-Client and go to the **Connection** tab, ensure **Meshtastic** is selected
4. Select your connection type (Bluetooth / USB Serial / WiFi/HTTP / WiFi/TCP (fast) / MQTT)
5. Click **Connect** and select your device from the picker
6. Wait for status to show **Configured**; you're connected

**MeshCore:**

1. Power on your MeshCore firmware device
2. In the Connection tab, select **MeshCore**
3. Choose **Bluetooth**, **Serial**, or **TCP** (enter the device's IP address and optional port for TCP; default port 5000)
4. Click **Connect**; the app fetches self info, contacts, and channels from the device
5. Wait for status to show **Configured**; contacts and channels are loaded

**MeshCom:**

1. Enable **MeshCom** under **App → Protocols** (accept the licensed amateur-radio notice if prompted)
2. Select **CM** (MeshCom, burgundy) at the top of the rail
3. In the Connection tab, choose **EXTUDP**, **KISS/TCP** (default port **8001**), **Serial**, or **Bluetooth**
4. Click **Connect** (BLE/serial: pick the radio; EXTUDP/KISS: ensure the node has ExtUDP/KISS enabled)
5. Wait for status to show **Configured**; device settings and telemetry load over Serial/BLE when available

**Reticulum:**

1. Select **RN** (Reticulum, yellow) at the top of the rail
2. Open the **Connection** tab and click **Start stack** (enable **Auto-start** to skip this on future launches)
3. On **Network**, generate or import your LXMF identity (the sidecar must be running)
4. On **Connection → Interfaces**, add transports (TCP hub, Auto, or RNode over USB/BLE/Wi‑Fi) and enable them; restart the stack after interface changes when using the full `rns-stack` build
5. Use **Chat** for LXMF DMs and voice memos (and **Share as paper** / **Scan paper** for offline encrypted handoff); **Games** for Tic-Tac-Toe / Chess / Four in a Row (or Challenge from Peers / Chat); **Call** for LXST voice; **Remote** for rnsh/rncp; **Chat** (RRC section) for hub rooms and **Hub** (RRC section) to host your own hub; **Peers** and **Topology** for path-table visibility; **Nomad Network** for browse + **My Pages** watched-folder hosting

For a fresh development checkout, install Rust, run `bash scripts/clone-ratspeak-stack.sh` to prepare the reviewed stack workspace, then `pnpm run reticulum:sidecar:build`. This sidecar also supplies Meshtastic and MeshCore BLE. Packaged releases include it automatically. See [docs/reticulum.md](docs/reticulum.md) and [Troubleshooting — Reticulum](docs/troubleshooting-reticulum.md#reticulum-sidecar-wont-start-or-health-poll-times-out).

### Auto-Reconnect

After a successful connection, Mesh-Client remembers your last device per protocol. On next launch:

- **Serial**: auto-connects silently in the background (Meshtastic, MeshCore, and MeshCom)
- **Bluetooth (all platforms)**: sidecar GATT auto-scans on launch and reconnects when the last device is discovered (no user gesture required). On Windows, unpaired radios are paired in the app (PIN prompt) before connecting.
- **WiFi / HTTP / TCP**: remembered Meshtastic HTTP/TCP, MeshCore TCP, and MeshCom KISS/TCP or EXTUDP addresses **auto-connect silently on launch** via `ProtocolAutoConnectCoordinator` (stays alive across tab switches). A one-click **Reconnect** card appears only when auto-connect fails or was cancelled by a manual Connect. Manual Connect cancels any in-flight auto-connect first (`cancelProtocolRfAutoConnect`).
- **MQTT**: auto-reconnects using saved broker settings (Meshtastic protobuf pipeline; MeshCore JSON v1 adapter; MeshCom custom brokers; select transport when connecting)
- **Reticulum**: with **Auto-start** enabled, the sidecar starts on launch; otherwise click **Start stack** on the Connection tab after opening the app

When both Meshtastic and MeshCore have different saved BLE peripherals, dual-radio wake/startup staggers auto-connect (active protocol first via `mesh-client:protocol`). Sleep/wake reconnect staggers Meshtastic (~4s) then MeshCore (~8s), with up to ~30s dual-radio settle — see [Troubleshooting — macOS sleep / wake](docs/troubleshooting.md#macos-sleep--wake-and-auto-reconnect).

### MQTT

Enter your broker URL, topic, and optional credentials in the MQTT section of the Connection tab. When connected, the section collapses to a compact info card showing the server, client ID, and topic. **Meshtastic** can send messages via MQTT without a radio. **MeshCore** MQTT-only sessions receive broker traffic, but outgoing chat is queued until an RF radio is connected, regardless of broker preset. **LetsMesh** public MQTT targets the **Analyzer** packet-logger model: optional RX summaries to `{topicPrefix}/meshcore/packets` when your radio is connected ([docs/letsmesh-mqtt-auth.md](docs/letsmesh-mqtt-auth.md)); MQTT-only channel chat to LetsMesh without a radio is not supported. **Meshtastic** uses the protobuf MQTT stack; **MeshCore** broker details are in [docs/meshcore-meshtastic-parity.md](docs/meshcore-meshtastic-parity.md). In **MeshCore** mode, the **LetsMesh** / **MeshMapper** / **Colorado Mesh** / **Waev** / **Meshat.se** / **MeshCore.CA** / **EastMesh** / **RF Lab** / **Chicagoland Mesh** / **Ripple Networks** presets fill those fields for the corresponding public networks. The device-signing presets (everything except Ripple / Custom) use the same contract as [meshcore-mqtt-broker](https://github.com/michaelhart/meshcore-mqtt-broker) with JWT `aud` matching the **broker hostname** you connect to (e.g. `mqtt-us-v1.letsmesh.net`, `mqtt.waev.app`, `mqtt1.meshcore.ca`, `mqtt.rflab.io`, `mqtt.chimesh.org`); mesh-client generates tokens from your imported MeshCore identity (`public_key` + `private_key` in config JSON). **Custom** settings also use device signing when the configured server matches a known device-signing broker hostname (e.g. `mqtt.waev.app`, `mqtt.rflab.io`, `mqtt.chimesh.org`); Custom is only non-device-signing for unmatched hosts. Use **Custom** and paste credentials manually if your operator issued different rules.

---

## Configuration

### Connection Types

**Meshtastic** supports BLE, USB serial, WiFi/HTTP, WiFi/TCP (fast, port 4403), and MQTT:

| Platform | Bluetooth | Serial | HTTP | TCP (4403) | MQTT |
| -------- | --------- | ------ | ---- | ---------- | ---- |
| macOS    | Yes       | Yes    | Yes  | Yes        | Yes  |
| Windows  | Yes       | Yes    | Yes  | Yes        | Yes  |
| Linux    | Yes       | Yes    | Yes  | Yes        | Yes  |

**MeshCore** supports BLE, Web Serial, TCP, and optional MQTT (broker JSON v1 adapter):

| Platform | Bluetooth | Serial | TCP | MQTT (JSON v1) |
| -------- | --------- | ------ | --- | -------------- |
| macOS    | Yes       | Yes    | Yes | Yes            |
| Windows  | Yes       | Yes    | Yes | Yes            |
| Linux    | Yes       | Yes    | Yes | Yes            |

**MeshCom** supports EXTUDP, KISS/TCP, USB serial, BLE, and optional custom MQTT:

| Platform | EXTUDP (:1799) | KISS/TCP (:8001) | Serial | Bluetooth | MQTT (custom) |
| -------- | -------------- | ---------------- | ------ | --------- | ------------- |
| macOS    | Yes            | Yes              | Yes    | Yes       | Yes           |
| Windows  | Yes            | Yes              | Yes    | Yes       | Yes           |
| Linux    | Yes            | Yes              | Yes    | Yes       | Yes           |

**Reticulum** uses the AGPL sidecar (no Meshtastic/MeshCore/MeshCom MQTT card). Common interfaces are configured on the Connection tab after **Start stack**; see the [full interface list](docs/reticulum.md#interface-management-connection-tab):

| Platform | TCP client | I2P | Auto (discovery) | RNode USB serial | RNode BLE | RNode Wi‑Fi (`tcp://:7633`) |
| -------- | ---------- | --- | ---------------- | ---------------- | --------- | --------------------------- |
| macOS    | Yes        | Yes | Yes              | Yes              | Yes       | Yes                         |
| Windows  | Yes        | Yes | Yes              | Yes              | Yes       | Yes                         |
| Linux    | Yes        | Yes | Yes              | Yes              | Yes       | Yes                         |

Sidecar dev build: `pnpm run reticulum:sidecar:build` ([Rust](https://rustup.rs/) required). Prepare a fresh checkout with `bash scripts/clone-ratspeak-stack.sh` first. The reviewed stack revisions live in the repo-local `.rsstack/` workspace (`rsReticulum`, `rsLXMF`, `rsNomad`, `rsLXST`, `lrgp-rs`) — see [docs/reticulum-development.md](docs/reticulum-development.md#building-the-sidecar-development).

### Tech Stack

| Component    | Technology                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop      | Electron                                                                                                                                                                                                                                                  |
| UI           | React 19 + TypeScript 6 + Zustand                                                                                                                                                                                                                         |
| Styling      | Tailwind CSS v4                                                                                                                                                                                                                                           |
| Localization | i18next + react-i18next; 16 languages; static JSON bundles                                                                                                                                                                                                |
| Meshtastic   | @meshtastic/core + transport-http, transport-web-serial (JSR); BLE via reticulum-sidecar btleplug GATT (all platforms)                                                                                                                                    |
| MeshCore     | @liamcottle/meshcore.js (Web Serial, TCP via main-process IPC); BLE via reticulum-sidecar btleplug GATT (all platforms)                                                                                                                                   |
| MeshCom      | First-party EXTUDP / KISS / serial / BLE codecs (`src/renderer/lib/meshcom/`); BLE via reticulum-sidecar GATT session `gatt:meshcom` (NUS wire = MeshCore)                                                                                                |
| Reticulum    | Sidecar (rsReticulum/rsLXMF/rsNomad/rsLXST/lrgp-rs): LXMF paper, LXST, LRGP Games, Nomad/RRC/Remote                                                                                                                                                       |
| Maps         | Leaflet + OpenStreetMap / Dark OpenStreetMap / USGS Topo via privileged `mesh-tiles:` + userData tile cache (Meshtastic/MeshCore/MeshCom node positions; Reticulum **Map** = local RMAP v4 discovery + link to rmap.world; **Topology** = RNS path graph) |
| Charts       | Recharts                                                                                                                                                                                                                                                  |
| Database     | SQLite (node:sqlite built-in, via db-compat.ts shim)                                                                                                                                                                                                      |
| Build        | esbuild + Vite + electron-builder + Flatpak (freedesktop 26.08, Electron2 BaseApp) + Nix flake + optional `cargo` sidecar                                                                                                                                 |

### Architecture

For detailed project structure, data flow, and code placement guidelines, see [ARCHITECTURE.md](ARCHITECTURE.md).

### Diagnostics Reference

For a detailed explanation of every diagnostic output; routing anomalies, RF findings, packet redundancy scores, map halos, and MQTT filtering; see [Diagnostics Reference](docs/diagnostics.md).

---

## Contributing / Development

For full local setup (shared requirements, npm/tooling install, test harness, and OS-specific steps/troubleshooting), see [docs/development-environment.md](docs/development-environment.md).

Documentation uses MkDocs; if you are updating docs, install the MkDocs Python dependency (`pnpm run docs:install`) and run `pnpm run docs:build`.

For coding conventions and PR workflow, see [CONTRIBUTING.md](CONTRIBUTING.md). Project roles and decision-making are documented in [GOVERNANCE.md](GOVERNANCE.md); near-term direction is in [ROADMAP.md](ROADMAP.md); security reporting, expectations, and the [security assurance case](docs/security-assurance.md) are linked from [SECURITY.md](SECURITY.md).

---

## Community

Join us on Discord (primary community chat): https://discord.com/invite/McChKR5NpS

- `#mesh-client-help` — help using the client, questions, and feedback
- `#mesh-client-dev` — development discussion

For searchable, asynchronous questions and proposals, use [GitHub Discussions](https://github.com/Colorado-Mesh/mesh-client/discussions). Actionable bugs and feature requests belong in [GitHub Issues](https://github.com/Colorado-Mesh/mesh-client/issues).

---

## Troubleshooting

See [Troubleshooting](docs/troubleshooting.md) for complete troubleshooting guidance.

---

## License

GPL-3.0-or-later; see [LICENSE](LICENSE) and [docs/license.md](docs/license.md).

## Credits

See [Credits](docs/credits.md).
