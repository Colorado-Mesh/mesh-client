# MeshCore MQTT authentication

This document describes the **device-signing** authentication contract shared by the public MeshCore MQTT presets: **LetsMesh** (US/EU), **MeshMapper**, **Colorado Mesh**, **Waev**, **Meshat.se**, **MeshCore.CA** (Primary/Backup), **EastMesh**, **RF Lab**, and **Chicagoland Mesh**. mesh-client uses the same contract as [meshcore-mqtt-broker](https://github.com/michaelhart/meshcore-mqtt-broker): MQTT username `v1_<64-hex public key>` (uppercase) and a password produced by `@michaelhart/meshcore-decoder` `createAuthToken`. The broker allowlist and each broker's WebSocket path live in [`letsMeshJwt.ts`](../src/renderer/lib/letsMeshJwt.ts) (`DEVICE_SIGNING_HOST_WS_PATHS`).

## JWT audience (`aud`)

The broker validates that the token’s `aud` claim matches its configured `AUTH_EXPECTED_AUDIENCE` when that value is set.

For **every device-signing preset**, mesh-client sets the JWT `aud` to the **same hostname as the MQTT connect server** (not a separate apex domain), via `letsMeshJwtAudience()`. Examples:

- **MQTT connect host/port**: the broker hostname (e.g. `mqtt-us-v1.letsmesh.net`, `mqtt.waev.app`, `mqtt1.meshcore.ca`) and `443` (WebSocket TLS).
- **JWT `aud`**: that exact connect hostname.

That aligns with common tooling such as [meshcoretomqtt](https://github.com/Cisien/meshcoretomqtt) (token `audience` matches the broker host). If your operator documents a different `aud`, use **Custom** MQTT and paste a manually generated token.

## WebSocket path (`wsPath`)

Device-signing brokers use one of two WebSocket paths, enforced on connect ([`letsMeshConnectionGuards.ts`](../src/renderer/lib/letsMeshConnectionGuards.ts)):

- **`/ws`** — LetsMesh (US/EU), MeshMapper, Colorado Mesh.
- **`/mqtt`** — Waev, Meshat.se, MeshCore.CA, EastMesh, RF Lab, Chicagoland Mesh.

Selecting a preset (or a broker toggle) sets the correct path; a mismatched `wsPath` blocks Connect with a clear error and raises the amber deviation banner.

## WebSocket idle / keepalive

Device-signing presets default to a **30s MQTT keepalive**; the **LetsMesh Region (US/EU)** buttons raise it to **60s**. Both values are treated as valid (no deviation banner). mqtt.js’s internal deadline is about **1.5× the keepalive**. The client sends **WebSocket `ping` frames** for proxy/LB idle paths, and periodically calls mqtt.js **`reschedulePing(true)`** so the internal keepalive timer resets when **PINGRESP** / **SUBACK** are not observed in time on the WebSocket path.

## Debugging connection vs auth

When investigating failures, use the **main process** log (not only the UI):

- **`[MeshcoreMqttAdapter] client error`** with “Not authorized” (or similar) **before** a phase timeout usually indicates **rejected credentials or JWT** (signature, expiry, or `aud`).
- **`no CONNACK`** (connect phase) with **no** preceding client error often points to **transport** (TLS/WebSocket stall, DNS, firewall). After CONNACK, subscribe is **non-blocking**: a **subscribe warning** in the UI (amber) means the broker reported a subscribe failure or the client could not confirm subscribe; the session may still deliver traffic depending on broker behavior and ACLs.

Meshtastic MQTT working on the same machine does not guarantee MeshCore LetsMesh will (different code path and broker), but it helps rule out total network outage.

## Manual token

After you connect a **MeshCore** radio successfully, mesh-client persists identity from the radio (via `exportPrivateKey`) in the **active MQTT cache** (`mesh-client:meshcoreIdentity`, optional encrypted private key). That is the identity used for LetsMesh JWT until you connect or restore a different device.

**Per-node archives** (`mesh-client:meshcore-key-backup:<nodeId>`) store the full public + private pair for each MeshCore node you back up from **Admin → Backup Keys**. Archives are independent of the active cache; **Admin → Restore** or **Restore from backup…** writes the selected pair to the radio and refreshes the active cache for MQTT. See [Key backup and cryptography](key-backup-and-crypto.md).

If you use MQTT **before** ever connecting a MeshCore radio, or stored identity is missing or corrupt, **import** identity under **Radio**, restore from **Admin → Restore**, or set **Custom** and paste username `v1_<public key>` and a token from tooling that matches your broker’s `AUTH_EXPECTED_AUDIENCE`.

## Packet logger / Analyzer

Many MeshCore MQTT operators run a **packet analyzer**: people contribute the packets their radio hears, and the analyzer builds a map and web UI from them. mesh-client can contribute in these ways, all off by default:

- **Observer** (Connection → MQTT): one switch that reports heard packets and the radio's status to the analyzers you pick. Use this one unless your broker is not on its list.
- **Manual feeds** (Connection → MQTT → **Advanced: manual feeds**): send heard packets, without a status message, to brokers the observer does not cover, such as your own server or Ripple Networks. Feeds saved in earlier versions are here and keep working. The section opens by itself when you have any.
- **Packet logger** on the chat connection: sends heard packets over that connection, without a status message. It is offered for **Custom** and **Ripple Networks**, and stays available if it was already on.

Both send the [packet message](#packet-message) below.

## Observer

An observer uploads what one radio hears, plus that radio's own status, the way [meshcoretomqtt](https://github.com/Cisien/meshcoretomqtt) and the MeshCore observer firmware do.

**Turn it on:** Connection → MQTT → **Observer**. Pick an **Area IATA** and up to ten analyzers: LetsMesh (US or EU), MeshMapper, Colorado Mesh (Colorado only), Waev, Meshat.se, MeshCore.CA, EastMesh (Australia only), RF Lab, or Chicagoland Mesh. Nothing is sent until an area and an analyzer are chosen and a MeshCore radio is connected. Colorado Mesh only accepts its 16 Colorado regional airport codes (`ALS`, `ASE`, `CEZ`, `COS`, `DEN`, `DRO`, `EGE`, `FNL`, `GJT`, `GUC`, `HDN`, `LAA`, `MTJ`, `PUB`, `STK`, `TEX`) or `test`; mesh-client warns if another code (such as `WBU`) is selected and offers the nearest Colorado region code. EastMesh (`mqtt2.eastmesh.au`) is intended for Eastern Australia observers and blocks non-Australian connections at its edge proxy.

If the area is unsupported, the observer skips Colorado Mesh until you select an accepted area. Other selected analyzers keep using the area you chose.

**Checking with Colorado Mesh Range Check:** On the [Range Check dashboard](https://rangecheck.meshcore.coloradomesh.org), select your observer **before generating a new code**. An observer marked **available** is outside the default targets. A code keeps its original selection. **No map** means the observer has no known coordinates and can still report a receipt.

Send the code on `#cm-reach` from a second radio for a direct test. If you send from the observer radio itself, it must hear a copy over the air, such as a repeater forwarding the message. The send acknowledgement alone does not count. Range Check orders receipts by when they arrive at the server.

**What is shared:** every MeshCore packet the radio hears, and the radio's name (or `mesh-client` if blank), public key, model, firmware version, radio settings, battery and packet counters. mesh-client adds no location. If the radio's own adverts carry a position, other observers can hear that as usual.

**What it needs:** the radio's private key, because analyzers check a login signed with it ([Manual token](#manual-token) explains where it comes from). The key stays on this computer; only the signature is sent. If the stored key belongs to another radio, the observer waits instead of reporting under the wrong name.

**Where to run it:** a radio that stays in one place gives analyzers the most useful data. MeshMapper asks for stationary observers.

**Behavior:**

- It starts by itself when a MeshCore radio connects, and after a restart, for as long as the switch is on. Switching it off, disconnecting the radio, or quitting reports `offline`.
- If chat or a feed already connects to the chosen analyzer with the same radio key, verified TLS, WebSocket path and port, the observer uses that connection. A manual feed keeps its own area even after the computer wakes. A custom connection to a different endpoint stays separate. A dedicated observer connection counts toward the ten feed connections.
- An analyzer that refuses the login, repeatedly closes right after connecting, or stays unreachable is shown in the section with **Retry**, and is tried again every 30 minutes.
- If you do not use MQTT chat, you can delete the broker under **Chat connection** and keep only the Observer (or manual feeds).
- **Disconnect all** on the MQTT card also switches the observer off.
- The setting belongs to the active mesh profile.

## Proactive JWT refresh

mesh-client proactively refreshes the JWT token **before** it expires to avoid connection drops. The client schedules a refresh **6 minutes before** the token's `exp` claim when connected. The refresh runs regardless of whether the mesh radio is active; MQTT-only connections also benefit.

If the refresh fails, the client falls back to on-demand refresh (token is regenerated on next connect attempt after expiry).

## Packet format

MeshCore MQTT uses JSON v1 envelopes for both chat messages and packet feeds.

### Chat envelope

Published to `{topicPrefix}/{pubKey}/chat` (with origin_id) or `{topicPrefix}/meshcore/chat`:

```json
{
  "v": 1,
  "text": "Hello world",
  "channelIdx": 0,
  "senderName": "MyNode",
  "senderNodeId": 12345678,
  "timestamp": 1699999999000
}
```

**Fields:**

- `v`: always `1` (version)
- `text`: message text, max 16000 chars
- `channelIdx`: channel index (0–255)
- `senderName`: optional sender display name, max 200 chars
- `senderNodeId`: optional sender node ID (number)
- `timestamp`: optional message timestamp (Unix ms)

When publishing with a `v1_<pubKey>` username, mesh-client adds `origin_id` (uppercase hex) to the envelope.

### Packet message

Published by the observer, manual feeds and the packet logger to `{topicPrefix}/{pubKey}/packets` for a `v1_<pubKey>` login, or `{topicPrefix}/meshcore/packets` for other logins. Values are strings, as meshcoretomqtt sends them:

```json
{
  "origin": "Base station",
  "origin_id": "AB…64 hex characters…CD",
  "timestamp": "2026-12-21T10:30:00.000Z",
  "type": "PACKET",
  "direction": "rx",
  "time": "10:30:00",
  "date": "21/12/2026",
  "len": "24",
  "packet_type": "5",
  "route": "F",
  "payload_len": "20",
  "raw": "1502A1B2…",
  "SNR": "10.5",
  "RSSI": "-90",
  "hash": "9F2C4E6A8B0D1F35"
}
```

- `origin`, `origin_id`: name and public key of the radio that heard the packet (`origin_id` only with a `v1_` login)
- `timestamp`, `time`, `date`: when it was heard, in UTC (`date` is DD/MM/YYYY)
- `len`, `payload_len`: bytes in the whole packet and in its payload
- `packet_type`, `route`: MeshCore payload type number, and `F` (flood), `D` (direct) or `T` (direct with transport codes)
- `path`: hop hashes of a direct packet, comma-separated; left out for floods
- `raw`: the whole packet in hex
- `SNR`, `RSSI`: signal at this radio, in dB and dBm
- `hash`: MeshCore's own packet hash (first 8 bytes of a SHA-256), the same for every observer that heard the packet

Frames that cannot be read as a MeshCore packet are not sent.

### Observer status message

Published by the observer to `{topicPrefix}/{pubKey}/status` when it connects, when the radio's first counters arrive, when its details change, and every 5 minutes. `offline` is sent when it stops, and is also the last will of each connection to a chosen analyzer that opens while the observer runs. Messages are not retained.

```json
{
  "status": "online",
  "timestamp": "2026-12-21T10:30:00.000Z",
  "origin": "Base station",
  "origin_id": "AB…64 hex characters…CD",
  "model": "Heltec V3",
  "firmware_version": "v1.12.0",
  "radio": "910.525,62.5,7,5",
  "client_version": "mesh-client/x.y.z",
  "stats": { "battery_mv": 4100, "uptime_secs": 86400, "noise_floor": -118 }
}
```

`radio` is frequency (MHz), bandwidth (kHz), spreading factor and coding rate. `stats` holds the counters the radio reports, and is left out when it reports none.
