# MeshCore in mesh-client

MeshCore is one of four protocols in mesh-client (cyan **MC** on the rail protocol switcher), alongside Meshtastic, Reticulum, and opt-in MeshCom. Enabled protocols can stay connected at the same time. This guide is the operator view of the MeshCore tab set: connect a companion radio, manage contacts and channels, chat and DMs, Repeaters and Rooms, companion CLI, and security. Wire-level repeater and room detail lives in the development docs linked from each section — this page stays at operator depth.

Related docs: [README — MeshCore Features](../README.md#meshcore-features), [Meshtastic vs MeshCore parity](meshcore-meshtastic-parity.md), [MeshCore troubleshooting](troubleshooting-meshcore.md), [Meshtastic](meshtastic.md), [Chat](chat.md), [EMCOMM](emcomm.md).

---

## What MeshCore is here

MeshCore companions speak a different companion protocol than Meshtastic. mesh-client talks to them over Bluetooth, USB serial, or TCP, and can also ingest public JSON MQTT chat. Panels are grouped into rail sections: **Chat**, **Network** (Contacts, Repeaters, Rooms, TAK), **Map**, **Monitor**, **Device** (Connection, Radio, Administration), then **Incident** and **App**.

Where Meshtastic uses **Nodes** and **Modules**, MeshCore uses **Contacts** and **Repeaters**. Room BBS traffic has its own **Rooms** tab (not channel chips in Chat).

---

## Quick start

1. Select **MC** (MeshCore, cyan) on the rail.
2. **Device → Connection**: pick **Bluetooth**, **USB Serial**, or **TCP**, then **Connect** (or configure MQTT for receive/uplink without a radio).
3. Wait for contacts and channels to finish loading. The header may show queued-message sync (**Fetching queued messages…** / **Sync now**).
4. **Chat** shows channels and DMs. Discover rooms under **Network → Room servers**; joined or engaged rooms appear under **Chat → Rooms**. **Contacts** defaults to chat users; use **All contacts** for every contact type (including Sensors), or the Repeaters / Rooms Network tabs for those types.
5. Open **Device → Radio** for name/position advert, channels, and regional flood scope before you transmit on a new mesh.

Optional: enable auto-connect on the Connection tab so the same radio reconnects on launch.

---

## Connect

| Connection type | What you need                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| Bluetooth LE    | MeshCore firmware on the radio; Bluetooth enabled. Pairing behaviour follows the OS (Windows can pair from the app). |
| USB Serial      | USB data cable; **Select Serial Port** after Connect.                                                                |
| TCP             | Hostname/IP of a companion that exposes MeshCore TCP (default port **5000**, including OpenHop / pyMC).              |
| MQTT            | Broker URL and MeshCore JSON chat path; presets include LetsMesh, MeshMapper, and others.                            |

Notes:

- A physical radio can belong to only one protocol at a time. If it is already connected as Meshtastic, disconnect there first (`blePeripheralInUse` style errors).
- BLE needs MeshCore GATT services; wrong firmware fails with a clear missing-services message.
- After sleep/wake, use **Disconnect → Connect** if auto-reconnect does not recover. Dual-radio BLE with Meshtastic uses a staggered wake settle.
- LetsMesh MQTT auth (v1 username / token): [LetsMesh MQTT auth](letsmesh-mqtt-auth.md).
- Share what your radio hears with LetsMesh, MeshMapper and other analyzers: [Observer](letsmesh-mqtt-auth.md#observer) (off by default).
- General BLE / serial / TCP / MQTT failures: [Troubleshooting](troubleshooting.md) and [MeshCore troubleshooting](troubleshooting-meshcore.md).

---

## Contacts

**Contacts** is the MeshCore node list. Contact types include **Chat**, **Repeater**, **Room**, and **Sensor** (plus placeholders the UI labels **None** / **Unknown**).

- The list defaults to **Type: Chat** (chat users only) because Repeaters and Rooms have their own Network tabs. Choose **All contacts** to see every type, or filter by **Type: Repeater** / **Type: Room**.
- Contacts arrive from heard **adverts**, radio contact sync after connect, optional MQTT stubs, and manual import / share.
- **Favourites** are exempt from age-based prune. Stars are stored with the contact.
- Built-in type filters: **Type: Chat** (default), **Type: Repeater**, **Type: Room**. Custom **Contact Groups** work the same as on Meshtastic — see [Settings — Contact groups](settings.md#contact-groups).
- **Radio →** contact management controls how the companion auto-adds adverts (**Auto add all** / **Auto add selected**, overwrite oldest non-favourites, max hops). **Offload** moves every contact from the radio to the app database, which frees the slots of a full radio table (~350). **Auto-offload when full** does the same when the radio table is full or nearly full, but leaves favourites on the radio.
- Deleting a contact removes local DB rows (and that room’s BBS messages) and removes the contact from the connected radio. Without a connected radio, or when the radio did not do it, the next contact sync with that radio does it, once. Starring the contact, messaging it, adding it again or restoring it from a backup before that sync cancels this. A radio that loses power right after the contact was removed can still have it; the app then shows it again, and you need to delete it once more. The contact returns when it is heard again, or when a radio lists it later because another program added it.
- The contact detail shows **Synced** when the connected radio has the contact, and **Only in DB** when only the app has it. Each complete contact list from the radio updates this. **Add to Radio** and **Remove from Radio** change the contact list of the connected radio; the app keeps the contact. **Add to Radio** sends the advertised name, the type and the flags that the contact had on the radio, and the favourite flag when it is starred. It does not send the permission to run commands on your radio: allow that again in the contact detail if you want it. With **Add to Radio**, a contact that the radio already has stays as it is there.

Export / share a contact from the contact detail when you need to move a public key to another operator.

---

## Channels

MeshCore channels are configured on **Device → Radio → Channels (MeshCore)** (and appear as Chat chips).

- Add, edit, or remove channel slots; set name and PSK; derive a key from a `#hashtag` where the UI offers it.
- Channel QR import/export can carry regional flood-scope preferences for mesh-client.
- **Single-packet rule:** outbound channel (and DM / room) text that does not fit one radio packet is **blocked** in the composer — mesh-client does not split MeshCore sends into `[i/N]` parts (busy repeaters drop parts). Inbound multi-part from other clients is still merged for display. Details and rationale: [Meshtastic vs MeshCore parity — Chat composer](meshcore-meshtastic-parity.md).
- Removing a channel chip or clearing history follows the shared Chat patterns — see [Chat](chat.md).

**Regional flood scope** limits which repeaters forward floods. Radio has two separate controls: **Send flood scope (messages)** for the per-send override used by messages/channel sends (per-view override beside Chat Send as Default / Unscoped / named hashtag), and **Flood advert scope (radio default)** for the persisted scope firmware uses for flood adverts (firmware v1.15+; plain region names such as `no-oslo` are accepted). The Flood Advert chevron menu can change the advert scope without sending. PSK still controls who can decrypt. Community naming: [RegionMesh MeshCore region configuration](https://www.regionmesh.com/meshcore-region-configuration/). Parity notes: [meshcore-meshtastic-parity.md — regional flood scope](meshcore-meshtastic-parity.md#meshcore-regional-flood-scope).

---

## Direct messages

Open a DM from a Chat contact or from Chat’s DM list.

- Delivery uses companion ACK / path feedback; failed sends show in the outbox with retry. Read [Chat — Outbox and delivery](chat.md) for shared honesty rules.
- Close or clear a DM thread from the conversation controls; that does not delete the contact from the radio by itself.
- If a multi-hop peer has no path, send a **Flood Advert** (header / Radio device actions) and wait for contact path updates before retrying.
- Optional **MeshCore Open wire (experimental)** under App enables keyed replies, compact `r:` reactions, and `g:` GIFs for Open-aware peers; default remains official companion keyless wire. See parity doc emoji / GIF sections.

---

## WADAMESH and meshcomod devices

WADAMESH firmware exposes three separate things that the UI names explicitly:

- **Bluetooth companion** — the full MeshCore companion link over BLE. No Wi-Fi needed; pair with the device PIN.
- **Wi-Fi companion (WebSocket)** — the same full MeshCore link over plain WebSocket on port 8765. In Connection → TCP/IP, enter `ws://<device-ip>:8765` (a pasted `http://<device-ip>:8765` is normalized; `wss://` is accepted for a TLS proxy). The root path is the companion protocol; `/term`, `/screen`, `/files`, and `/mirror` are browser console paths and are rejected. Stock firmware is plain `ws://`, with the same LAN trust model as TCP 5000.
- **Device web console** — the separate browser UI served over HTTP on the same port. It needs on-device approval or a six-digit code, handles device-only settings, Lua apps, live screen, and files, and is not the app's data connection.

The **WADAMESH device** card on Connection shows the current companion link separately from the console (or **No companion link connected** while disconnected), includes the Bluetooth / Wi-Fi companion / console trade-offs, probes `/api/info` on a user-entered or derived address, and offers **Connect as MeshCore device (Wi-Fi companion)** from that address (converted to the root `ws://` companion URL) when disconnected. Enabled console tabs open in a separate sandboxed window (no preload or Node integration; same-origin navigation only). With Bluetooth or USB, enter the device's Wi-Fi address to check the console.

For WADAMESH firmware the Radio tab's **Companion device settings** section loads the device's own Settings pages through the WADAMESH web-console `/term` Settings protocol (`@cfg`), so display, GPS, notification, retry and other WADAMESH-native pages stay available even though the firmware's companion CLI omits MeshCore v1.19's stock aliases. The first connection asks you to approve **Mesh Client** on the device screen (or enter the 6-digit device code); approval can be remembered on the device. The settings bridge requires an `https://` TLS proxy address because it carries the browser approval id and six-digit code; stock firmware that only serves plain HTTP `/term` stays available through the on-device settings or a TLS proxy, while the separate console window still probes and opens the plain HTTP console. Saved console addresses are keyed to the connected radio's public key (if the key is not known yet, enter the address manually).

The Device section includes a dedicated **Terminal** tab for MeshCore (when companion CLI is supported): arbitrary companion CLI commands, read-only quick probes, command history with Up/Down, transcript filtering, `.help` / `.clear` / `.export` local commands, secret redaction, and dangerous-command confirmations. WADAMESH/meshcomod's built-in `Meshcomod` device-local command contact is filtered out of Chat DMs and its open tabs, so terminal traffic never appears as a conversation. Firmware-specific commands the companion CLI does not support should be run from the device web console.

**Observation analytics:** the MeshCore **Stats** panel adds windowed 5 / 15 / 60 minute views over the current session's RX observations and known repeater keys: payload-type traffic mix, hop counts, path-hash widths, packet sizes, top senders, recent adverts, repeaters heard in paths, inferred repeater links/backbone, senders with changing paths, sender SNR, and a direct-positioned DX log. Counts only; message text is never read or stored, and relay inference is best effort.

**Rep Check:** the Repeaters toolbar opens a bounded batch dialog (up to 20 repeaters, one explicit trace each, sequential, Stop ends after the current trace).

**From the WADAMESH apps catalog:** MECP (mesh-client is at 1.6.1), contact cards, weather posts, reactions, and repeater tools already have desktop equivalents. The **Compress** app is a manual base64/SMAZ text tool, not an automatic companion message flag; mesh-client does not silently compress or guess-decode chat from it. Active **Discover** relies on firmware-side mesh APIs that are not exposed by stock companion commands, so it stays in the device app/console. Games, media, ebooks, device-sensor tools, and the Lua Store are intentionally not ported.

## Repeaters

The **Repeaters** tab is MeshCore repeater (and room-row) administration: status, sensors/telemetry, neighbors, ping/trace, and an expandable CLI. Prefer **Contacts** search for day-to-day lookup on large meshes; open Repeaters when you need bulk admin.

**Path-hash collisions:** the Repeaters toolbar has a collapsible **Path-hash collisions** report. It groups Repeater and Room contacts with known public keys by shared 1–4 byte key prefixes and, for each colliding member, shows the shortest prefix that tells it apart. A collision only causes ambiguity at the hash width it lists; the report is read-only and never changes radio settings.

**Radio health history:** on the connected MeshCore node's detail, **Radio health history** charts sampled channel load, receive/transmit split, noise floor, and — when the firmware reports a receive-error counter — the share of frames reported damaged. Samples are derived from the existing local stats poll, stored at most once a minute per identity and radio for seven days, and gaps or counter resets break the line rather than showing a value. No duty-cycle ceiling is assumed when the radio does not report one.

**Link Test:** a MeshCore **Repeater** detail has a collapsible Link Test that sends a user-started, bounded sequence of traces (20 s, 1 min, or 5 min intervals; at most 60 samples). It shows destination SNR and last-hop SNR per attempt, counts lost attempts, and saves completed/cancelled runs per identity and target. Nothing runs until **Start**; it stops on **Stop**, sample cap, panel close, protocol/identity change, disconnect, or app exit, and never resumes after restart. Round-trip time is not reported by this companion trace and is not invented.

Operator summary only — do not treat this page as the zero-hop / multi-hop RPC contract. Full behaviour, timeouts, and path rules: [MeshCore Repeaters (developer)](development/meshcore-repeaters.md). Field failures: [MeshCore troubleshooting](troubleshooting-meshcore.md).

---

## Rooms (BBS)

**Rooms** is the MeshCore room-server (BBS) UI. Login and posts use the companion radio over **RF** (BLE, serial, or TCP) — **MQTT does not carry room login/post**.

- Blank guest login is read-only when the room allows it; guest password **`hello`** is the usual read/write default; admin uses the room password.
- Pressing **Login** with **Remember password** ticked stores a per-room secret on this computer and turns on **Auto-login when connected** (**Continue read-only** saves nothing). Auto-login and **Auto-sync** (re-login on a timer while the radio stays connected) are in **Room details**, which opens from the room header before or after you log in. Auto-login needs a saved password, so turning it on while logged in saves the password you logged in with.
- Posts appear under Rooms (not Chat channel chips). Unread badges the Rooms tab.
- Room ACL / CLI admin for a room server also appears on Repeaters room rows.

Operator depth and wire notes: [MeshCore Rooms (developer)](development/meshcore-rooms.md). Login problems: [MeshCore troubleshooting — Room server](troubleshooting-meshcore.md#meshcore-room-server-login-posts-and-windows-10).

---

## Companion CLI

Companions that report a new enough protocol version expose **Companion CLI** settings on Radio (device / radio / WiFi groups), plus reboot / power-off helpers that reconnect cleanly after a planned reboot.

- Local CLI is for the connected companion (settings, reboot). Secrets such as WiFi password and BLE PIN are write-scoped and redacted in logs and support bundles.
- **Remote CLI** on another chat companion requires the peer’s contact flag that allows it; grant/revoke from that contact’s detail.
- Sensor **telemetry push** subscriptions (when firmware supports them) live on Sensor contact detail.

Developer reference: [MeshCore companion CLI](development/meshcore-companion-cli.md). Repeater/room CLI remains under Repeaters — see the Repeaters development doc.

---

## Security

MeshCore **Admin → Key Backup / Restore** covers per-`nodeId` archives; **Security** covers signing and export/import helpers. It does **not** implement Meshtastic-style PKI remote admin. Active MQTT identity cache keys are documented with the backup flow.

See [Key backup and crypto](key-backup-and-crypto.md). Flash or replace firmware only after you have a backup you can restore — [Firmware](firmware.md).

---

## MECP, TAK, and Incident

| Feature      | On MeshCore                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| **MECP**     | Same Chat buttons and Incident tab as other protocols; flood scope follows the channel Send override. [EMCOMM](emcomm.md) |
| **TAK**      | MeshCore nodes feed the CoT gateway like Meshtastic. [TAK gateway](tak.md)                                                |
| **Incident** | Always-visible rail tab; map layer **Emergency incidents**. [EMCOMM](emcomm.md)                                           |

---

## Differences from Meshtastic

Do not duplicate the full matrix here. For transports, MQTT wire shape, hops, rooms, flood scope, reactions, and every known gap, use [Meshtastic vs MeshCore feature parity](meshcore-meshtastic-parity.md). High-level operator contrasts:

- Contacts + Repeaters + Rooms instead of Nodes + Modules
- Single-packet outbound chat (no multi-part send)
- JSON MQTT chat (and LetsMesh packet JSON) instead of Meshtastic protobuf envelopes
- No Meshtastic channel URL scheme or PKC remote admin

---

## Troubleshooting

Start here: [MeshCore troubleshooting](troubleshooting-meshcore.md).

Also useful:

- [Troubleshooting — MeshCore section](troubleshooting.md#meshcore) (index into the dedicated page)
- [USB serial frozen](troubleshooting.md#meshcore--meshtastic-usb-serial-app-frozen-or-stuck-on-reconnecting)
- [Bluetooth](troubleshooting.md#bluetooth-ble) / [Wi-Fi, HTTP, and TCP](troubleshooting.md#wi-fi-http-and-tcp) / [MQTT](troubleshooting.md#mqtt)

### Related

- [Chat](chat.md)
- [Maps](maps.md)
- [Settings](settings.md)
- [Diagnostics](diagnostics.md)
- [Firmware](firmware.md)
