# Local HTTP API

Mesh Client can expose a **localhost-only HTTP and WebSocket API** (API v1) so scripts and companion tools can read mesh state and send chat on the **active protocol tab**. It is similar in spirit to the TAK gateway: a local integration surface owned by the desktop app.

Enable the listener under **App → Local API**. Constants and route paths live in [`src/shared/hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts).

This page is the reference for the HTTP surface. It describes every route, request field, response field, and error the current server can return. For implementation detail, see [Implementation map](#implementation-map).

## Concepts and usage

- **Base URL:** `http://127.0.0.1:<port>`. The default port is **18765**.
- **Bind address:** loopback only (`127.0.0.1`); it is not configurable.
- **Scope:** reads and sends use the identity the **focused protocol tab** shows. Switching protocol tabs or identities changes what the next request sees.
- **Transport:** JSON over HTTP. `/api/v1/events` is a WebSocket that currently sends one greeting and no further events.
- **Versioning:** routes are namespaced under `/api/v1`. Treat response objects as additive: a future release may add fields, but existing field names and meanings stay stable within `/api/v1`.
- **No CORS:** the API is for scripts, not browser pages. Browser requests are refused (see [Browsers are refused](#browsers-are-refused)).

### Enable the listener

Open **App → Local API**, then turn on **Enable**. With authentication required, save a user ID and password first; the listener will not start without them.

The enabled flag is saved only after the listener is actually up. If the port is in use (by another program or a second copy of Mesh Client), enabling fails, the API stays off, and Settings names the taken port. The same happens when applying a new port or saving new credentials restarts the listener on a taken port.

If the listener cannot start at launch, the saved flag stays on so the next launch tries again, and Settings shows that the API is on but not listening. While the API is enabled, the status bar shows a Computer indicator (listening = ok, enabled but not listening = warn); clicking it opens **App → Local API**.

## Security and authentication

### Security defaults

| Setting        | Default                               |
| -------------- | ------------------------------------- |
| Server enabled | **Off**                               |
| Authentication | **Off** (operator can require Basic)  |
| Bind address   | **127.0.0.1** only (not configurable) |

Loopback TCP does not identify the desktop OS user. Authentication is **optional**: the operator can enable the listener with or without credentials.

### HTTP Basic authentication

When **Authentication required** is on, a **User ID** and **Password** must be saved before the listener starts. Every route, including health and WebSocket upgrades, requires:

```http
Authorization: Basic base64(userid:password)
```

Rules:

- Passwords must be at least **12** characters (`LOCAL_API_PASSWORD_MIN_LENGTH`) and at most **256**.
- User IDs are trimmed, must be non-empty, and may not contain a colon; HTTP Basic splits `userid:password` at the first colon.
- A legacy stored user ID that contains a colon is ignored and cleared on load.
- Credentials are stored in `secure_secrets` under `localApi:basicAuth`, not in plaintext `app_settings`.
- IPC status never returns the password.
- Forgetting credentials while the server is enabled and authentication is required stops the listener. With authentication off, the listener can keep running without Basic.

When authentication is off, Basic is not checked. Origin / `Sec-Fetch-Site` refusal and rate limits still apply.

### Browsers are refused

The API is for scripts, not web pages. Any request that carries either header is refused with **403**:

- `Origin` — every cross-origin `POST` and every WebSocket handshake from a page, including `Origin: null`.
- `Sec-Fetch-Site` — every request a browser makes to `127.0.0.1`, including no-cors `GET`s such as an image.

The refusal happens before authentication and before either rate budget. A page therefore cannot send as the user with Basic credentials the browser has cached, and cannot use up the budgets below.

Response:

```json
{ "ok": false, "error": "browser_request_refused" }
```

curl and Node `fetch` send neither header by default. If your client adds one, remove it. Opening the health URL in a browser is refused too.

`POST /api/v1/messages/send` also requires `Content-Type: application/json` (parameters such as `charset` are allowed). Anything else gets **415** `unsupported_media_type` before the body is read.

### Rate limits

| Budget                                 | Default | Scope                      |
| -------------------------------------- | ------- | -------------------------- |
| Overall HTTP and WebSocket requests    | **240** | Per server, rolling minute |
| Failed Basic-auth attempts (HTTP + WS) | **30**  | Per server, rolling minute |

Exhausted budgets return **429** `{ "ok": false, "error": "rate_limited" }`.

The auth-failure budget is checked before the password. A local process that sends 30 wrong passwords in a minute locks out every client, the real one included, until the minute passes. A correct password during the lockout also gets **429**, so the lockout does not tell a guesser which attempt was right. Loopback gives no per-client identity to split the budgets by. If your script gets **429**, wait a minute and look for another program on the machine probing the port.

### Request handling order

The server applies checks in this order:

1. Browser-header refusal → **403**.
2. Overall request budget → **429**.
3. Route and method match → **404** if no route matches.
4. Authentication for the matched route → **401**, or **429** when the auth-failure budget is exhausted.
5. For `POST /api/v1/messages/send`: content type → body read and validation → renderer bridge.

An unknown path or method consumes the overall request budget but is answered without authentication.

## Endpoints

| Method | Path                    | Purpose                                         |
| ------ | ----------------------- | ----------------------------------------------- |
| `GET`  | `/api/v1/health`        | App version and whether a radio link is up      |
| `GET`  | `/api/v1/nodes`         | Nodes or contacts of the focused tab's identity |
| `GET`  | `/api/v1/messages`      | Recent messages for the focused identity        |
| `POST` | `/api/v1/messages/send` | Send JSON chat on the focused identity          |
| `WS`   | `/api/v1/events`        | WebSocket greeting; no event stream yet         |

### GET /api/v1/health

Returns the app version, whether a radio link is up, and whether authentication is enabled.

**Parameters:** none.

**Response `200`:**

```json
{
  "ok": true,
  "version": "1.2.3",
  "connected": true,
  "authEnabled": false
}
```

| Field         | Type    | Description                                                                                                 |
| ------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `ok`          | boolean | Always `true` on success.                                                                                   |
| `version`     | string  | Running Mesh Client version.                                                                                |
| `connected`   | boolean | True while a Meshtastic or MeshCore radio link is up or the Reticulum sidecar runs. It does not count MQTT. |
| `authEnabled` | boolean | Whether HTTP Basic is required.                                                                             |

`connected` can read `false` while a send over MQTT succeeds.

**Errors:** `401` when authentication is required and missing or wrong; `401` when auth is required but no credentials are stored; `429` when a budget is exhausted.

**Example:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/health"
```

### GET /api/v1/nodes

Returns the nodes or contacts for the identity the focused protocol tab shows.

**Parameters:** none.

**Response `200`:**

```json
{
  "ok": true,
  "identityId": "identity-123",
  "protocol": "meshtastic",
  "nodes": []
}
```

| Field        | Type             | Description                                                               |
| ------------ | ---------------- | ------------------------------------------------------------------------- |
| `ok`         | boolean          | Always `true` on success.                                                 |
| `identityId` | string \| null   | Focused identity ID, or `null` before the renderer has reported one.      |
| `protocol`   | string \| null   | `meshtastic`, `meshcore`, `meshcom`, or `reticulum`; `null` before focus. |
| `nodes`      | array of objects | Table rows for the focused protocol; newest first.                        |

Before the renderer has reported a focused identity (briefly after launch), both `identityId` and `protocol` are `null` and `nodes` is empty.

Rows are table rows with a fixed column list (`LOCAL_API_COLUMNS` in `local-api-reads.ts`). A column added to a table later is not returned until it is added to that list.

| Focused protocol | `/nodes` reads                                                   |
| ---------------- | ---------------------------------------------------------------- |
| Meshtastic       | `nodes`, every row (the table has no identity column)            |
| MeshCore         | `meshcore_contacts` for the identity, newest `last_advert` first |
| MeshCom          | `meshcom_contacts` under the stable MeshCom slot                 |
| Reticulum        | `reticulum_destinations`, every row (no identity column)         |

Meshtastic and MeshCore also return rows saved before identities existed (an empty `identity_id`) for the offline identity, as their chat views do. Meshtastic `nodes` and Reticulum `reticulum_destinations` have no identity column, so those two routes return every identity's rows.

**Errors:** `401`, `429`.

**Example:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/nodes"
```

### GET /api/v1/messages

Returns recent chat rows for the focused identity.

**Parameters:**

| Name    | In    | Type    | Default | Description                                                          |
| ------- | ----- | ------- | ------- | -------------------------------------------------------------------- |
| `limit` | query | integer | `200`   | Maximum rows. Values below `1` clamp to `1`; above `2000` to `2000`. |

An unparseable `limit` falls back to the default. `LOCAL_API_MESSAGES_DEFAULT_LIMIT` is **200**; `LOCAL_API_MESSAGES_MAX_LIMIT` is **2000**.

**Response `200`:**

```json
{
  "ok": true,
  "identityId": "identity-123",
  "protocol": "meshcore",
  "messages": []
}
```

| Field        | Type             | Description                                                               |
| ------------ | ---------------- | ------------------------------------------------------------------------- |
| `ok`         | boolean          | Always `true` on success.                                                 |
| `identityId` | string \| null   | Focused identity ID, or `null` before the renderer has reported one.      |
| `protocol`   | string \| null   | `meshtastic`, `meshcore`, `meshcom`, or `reticulum`; `null` before focus. |
| `messages`   | array of objects | Table rows for the focused protocol; newest first.                        |

| Focused protocol | `/messages` reads                                      |
| ---------------- | ------------------------------------------------------ |
| Meshtastic       | `messages` for the identity, by receipt time           |
| MeshCore         | `meshcore_messages` for the identity, by receipt time  |
| MeshCom          | `meshcom_messages` under the stable MeshCom slot       |
| Reticulum        | `reticulum_messages` for the identity, by receipt time |

MeshCore room posts are rows of `meshcore_messages` and are included. Other tables (RRC rooms, telemetry, position history) are not exposed.

**Errors:** `401`, `429`.

**Example:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/messages?limit=50"
```

### POST /api/v1/messages/send

Sends a chat message on the focused identity. The renderer decides whether that identity can send: an RF link or MQTT for Meshtastic, MeshCore and MeshCom, or the running sidecar for Reticulum. An MQTT-only connection can send.

**Headers:**

| Header          | Required | Value                                                 |
| --------------- | -------- | ----------------------------------------------------- |
| `Content-Type`  | yes      | `application/json` (a `charset` parameter is allowed) |
| `Authorization` | if auth  | `Basic base64(userid:password)`                       |

**Request body:**

```json
{
  "text": "Hello from curl",
  "channel": 0,
  "toNode": null
}
```

| Field     | Type            | Default | Description                                                                 |
| --------- | --------------- | ------- | --------------------------------------------------------------------------- |
| `text`    | string          | —       | Message text. Required, non-empty, at most **32,768** characters.           |
| `channel` | integer         | `0`     | Channel index. Must be an integer `>= 0`.                                   |
| `toNode`  | integer \| null | `null`  | Node number for a direct message. Omit or send `null` to send on `channel`. |

**Response `200`:**

```json
{ "ok": true, "messageId": "message-id" }
```

| Field       | Type   | Description                                                               |
| ----------- | ------ | ------------------------------------------------------------------------- |
| `ok`        | true   | The renderer accepted the send.                                           |
| `messageId` | string | ID assigned by the renderer. May be absent in a minimal success response. |

**Errors:**

| Status | Error                     | Cause                                                                                                 |
| ------ | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_body`            | Malformed JSON, empty `text`, `text` over 32,768, negative/fractional `channel`, fractional `toNode`. |
| `401`  | —                         | Authentication required and missing or wrong. No JSON body; `WWW-Authenticate` is set.                |
| `403`  | `browser_request_refused` | Browser `Origin` or `Sec-Fetch-Site` header.                                                          |
| `413`  | `body_too_large`          | Body over `LOCAL_API_MAX_BODY_BYTES` (64 KiB).                                                        |
| `415`  | `unsupported_media_type`  | `Content-Type` is not JSON.                                                                           |
| `429`  | `rate_limited`            | Overall or auth-failure budget exhausted.                                                             |
| `502`  | `send_failed`             | The send could not be queued, the renderer did not answer within 30 s, or it failed.                  |
| `502`  | `no_renderer`             | The main window is closed.                                                                            |
| `503`  | `disconnected`            | The focused identity has no RF link, MQTT connection, or running sidecar.                             |
| `500`  | `internal_error`          | Unexpected server failure.                                                                            |

Bodies over 64 KiB get **413** once the client has finished sending; a body that keeps coming past a further 8 MiB is cut off.

**Example:**

```bash
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:18765/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from curl","channel":0}'
```

### WS /api/v1/events

The WebSocket endpoint authenticates like the HTTP routes, then sends one greeting and stays open.

**Server greeting:**

```json
{ "type": "hello", "ok": true }
```

The main process can also broadcast JSON payloads to every open socket through the `localApi:bridgePushEvent` IPC bridge (`broadcastEvent` in `local-api-server.ts`). That path serializes the payload as-is: it does not validate the shape and does not require `ok`, `type`, or any other field. The current renderer does not emit events on this path, so in practice clients should expect only the greeting unless a future build starts broadcasting.

Clients should tolerate arbitrary JSON and keep the socket open for compatibility with clients that already subscribe.

**Upgrade errors:** browser requests get **403**; missing/wrong credentials get **401**; exhausted budgets get **429**. An upgrade to any other path is closed.

**Example:**

```bash
# --basic-auth takes the raw user:password value; websocat base64-encodes it.
websocat --basic-auth 'myuser:mypass' "ws://127.0.0.1:18765/api/v1/events"
```

Omit `--basic-auth` when authentication is off.

## Response data model

All successful responses are JSON objects with `ok: true`. `/nodes` and `/messages` add the focused `identityId` and `protocol`.

`channel_key` is never returned from either message table. It is a 64-bit digest of the channel name and secret, so a guessable PSK could be confirmed against it offline. None of these tables stores a raw PSK or a private key.

Reticulum message rows include `attachment_path` and `attachments_json`, which are local file paths. Review them before sharing an API response.

### Meshtastic `/nodes` fields

| Field                 | Type            | Notes                           |
| --------------------- | --------------- | ------------------------------- |
| `node_id`             | integer         | Meshtastic node number.         |
| `long_name`           | string \| null  |                                 |
| `short_name`          | string \| null  |                                 |
| `hw_model`            | string \| null  |                                 |
| `snr`                 | number \| null  |                                 |
| `rssi`                | number \| null  |                                 |
| `battery`             | integer \| null | Percent.                        |
| `last_heard`          | integer \| null | Unix epoch seconds.             |
| `latitude`            | number \| null  |                                 |
| `longitude`           | number \| null  |                                 |
| `role`                | string \| null  |                                 |
| `hops_away`           | integer \| null |                                 |
| `via_mqtt`            | integer \| null | `0` or `1`.                     |
| `voltage`             | number \| null  |                                 |
| `channel_utilization` | number \| null  |                                 |
| `air_util_tx`         | number \| null  |                                 |
| `altitude`            | integer \| null | Metres.                         |
| `favorited`           | integer         | `0` or `1`.                     |
| `source`              | string          | `rf` or `mqtt`.                 |
| `num_packets_rx_bad`  | integer \| null |                                 |
| `num_rx_dupe`         | integer \| null |                                 |
| `num_packets_rx`      | integer \| null |                                 |
| `num_packets_tx`      | integer \| null |                                 |
| `hops`                | integer \| null |                                 |
| `path`                | string \| null  | Stored path text.               |
| `public_key`          | string \| null  | 64 hex characters when present. |

### Meshtastic `/messages` fields

| Field                  | Type            | Notes                                       |
| ---------------------- | --------------- | ------------------------------------------- |
| `id`                   | integer         | Local SQLite row ID.                        |
| `identity_id`          | string          |                                             |
| `sender_id`            | integer \| null | Node number.                                |
| `sender_name`          | string \| null  |                                             |
| `payload`              | string          | Message text.                               |
| `channel`              | integer         | Channel index; direct messages use `-1`.    |
| `timestamp`            | integer         | Message stamp in epoch milliseconds.        |
| `packet_id`            | integer \| null |                                             |
| `status`               | string \| null  | Delivery/queue status.                      |
| `error`                | string \| null  |                                             |
| `emoji`                | integer \| null |                                             |
| `reply_id`             | integer \| null |                                             |
| `to_node`              | integer \| null |                                             |
| `mqtt_status`          | string \| null  |                                             |
| `received_via`         | string \| null  |                                             |
| `reply_preview_text`   | string \| null  |                                             |
| `reply_preview_sender` | string \| null  |                                             |
| `rx_hops`              | integer \| null |                                             |
| `via_store_forward`    | integer         | `0` or `1`.                                 |
| `radio_node_id`        | integer \| null |                                             |
| `received_at`          | integer \| null | Local receipt time in epoch milliseconds.   |
| `mesh_beacon`          | string \| null  | JSON Mesh Beacon display metadata (no PSK). |
| `local_outbound`       | integer         | `1` when this app originated the message.   |

### MeshCore `/nodes` fields

| Field                      | Type            | Notes               |
| -------------------------- | --------------- | ------------------- |
| `identity_id`              | string          |                     |
| `node_id`                  | integer         |                     |
| `public_key`               | string          | Hex public key.     |
| `adv_name`                 | string \| null  |                     |
| `contact_type`             | integer         |                     |
| `last_advert`              | integer \| null | Unix epoch seconds. |
| `adv_lat`                  | number \| null  |                     |
| `adv_lon`                  | number \| null  |                     |
| `last_snr`                 | number \| null  |                     |
| `last_rssi`                | number \| null  |                     |
| `favorited`                | integer         | `0` or `1`.         |
| `nickname`                 | string \| null  |                     |
| `contact_flags`            | integer         |                     |
| `last_rf_transport_scope`  | integer \| null |                     |
| `last_rf_transport_return` | integer \| null |                     |
| `hops_away`                | integer \| null |                     |
| `on_radio`                 | integer         | `0` or `1`.         |
| `last_synced_from_radio`   | string \| null  |                     |

### MeshCore `/messages` fields

| Field                   | Type            | Notes                                     |
| ----------------------- | --------------- | ----------------------------------------- |
| `id`                    | integer         | Local SQLite row ID.                      |
| `identity_id`           | string          |                                           |
| `sender_id`             | integer \| null |                                           |
| `sender_name`           | string \| null  |                                           |
| `payload`               | string          | Message text.                             |
| `payload`               | string          | Message text.                             |
| `meshcore_wire_text`    | string \| null  | Exact MeshCore on-air body.               |
| `channel_idx`           | integer         | Channel index; room posts use `-2`.       |
| `timestamp`             | integer         | Message stamp in epoch milliseconds.      |
| `local_order`           | integer \| null | Local insert ordering.                    |
| `status`                | string \| null  |                                           |
| `packet_id`             | integer \| null |                                           |
| `emoji`                 | integer \| null |                                           |
| `reply_id`              | integer \| null |                                           |
| `to_node`               | integer \| null |                                           |
| `received_via`          | string \| null  |                                           |
| `rx_packet_fingerprint` | string \| null  |                                           |
| `reply_preview_text`    | string \| null  |                                           |
| `reply_preview_sender`  | string \| null  |                                           |
| `rx_hops`               | integer \| null |                                           |
| `rx_path_hash_bytes`    | integer \| null |                                           |
| `room_server_id`        | integer \| null |                                           |
| `radio_node_id`         | integer \| null |                                           |
| `received_at`           | integer \| null | Local receipt time in epoch milliseconds. |

### MeshCom `/nodes` fields

| Field         | Type            | Notes       |
| ------------- | --------------- | ----------- |
| `callsign`    | string          |             |
| `identity_id` | string          |             |
| `node_id`     | integer         |             |
| `lat`         | number \| null  |             |
| `lon`         | number \| null  |             |
| `batt`        | integer \| null | Percent.    |
| `hw_id`       | integer \| null |             |
| `last_heard`  | integer \| null |             |
| `favorited`   | integer         | `0` or `1`. |

### MeshCom `/messages` fields

| Field              | Type            | Notes                                     |
| ------------------ | --------------- | ----------------------------------------- |
| `id`               | integer         | Local SQLite row ID.                      |
| `identity_id`      | string          | Stable MeshCom slot.                      |
| `msg_id`           | string \| null  |                                           |
| `from_call`        | string \| null  |                                           |
| `to_call_or_group` | string \| null  |                                           |
| `text`             | string          | Message text.                             |
| `channel_idx`      | integer         |                                           |
| `path`             | string \| null  |                                           |
| `rssi`             | number \| null  |                                           |
| `snr`              | number \| null  |                                           |
| `hw_id`            | integer \| null |                                           |
| `received_via`     | string \| null  |                                           |
| `timestamp`        | integer         |                                           |
| `status`           | string \| null  |                                           |
| `received_at`      | integer \| null | Local receipt time in epoch milliseconds. |

### Reticulum `/nodes` fields

| Field                    | Type            | Notes       |
| ------------------------ | --------------- | ----------- |
| `destination_hash`       | string          | Hex hash.   |
| `display_name`           | string \| null  |             |
| `last_heard`             | integer \| null |             |
| `favorited`              | integer         | `0` or `1`. |
| `is_contact`             | integer         | `0` or `1`. |
| `icon_name`              | string \| null  |             |
| `icon_color`             | string \| null  |             |
| `verified`               | integer         | `0` or `1`. |
| `verified_identity_hash` | string \| null  |             |
| `verified_at`            | integer \| null |             |

### Reticulum `/messages` fields

| Field                      | Type            | Notes                                     |
| -------------------------- | --------------- | ----------------------------------------- |
| `id`                       | integer         | Local SQLite row ID.                      |
| `identity_id`              | string          |                                           |
| `sender_id`                | string          |                                           |
| `sender_name`              | string \| null  |                                           |
| `payload`                  | string          | Message text.                             |
| `timestamp`                | integer         | Message stamp in epoch milliseconds.      |
| `to_hash`                  | string \| null  |                                           |
| `reply_to_hash`            | string \| null  |                                           |
| `message_hash`             | string \| null  |                                           |
| `received_via`             | string \| null  |                                           |
| `delivery_status`          | string \| null  |                                           |
| `delivery_method`          | string \| null  |                                           |
| `delivery_attempts`        | integer \| null |                                           |
| `next_delivery_attempt_at` | integer \| null |                                           |
| `attachment_path`          | string \| null  | Local filesystem path.                    |
| `attachments_json`         | string \| null  | JSON array of attachment metadata.        |
| `audio_mode`               | integer \| null |                                           |
| `audio_duration_sec`       | number \| null  |                                           |
| `received_at`              | integer \| null | Local receipt time in epoch milliseconds. |

## Error response shape

Most errors are JSON:

```json
{ "ok": false, "error": "invalid_body" }
```

The exception is **401** authentication failure, which has an empty body and a `WWW-Authenticate: Basic realm="Mesh Client Local API"` header. WebSocket upgrade failures return a raw HTTP status instead of a JSON body.

| Status | Error                     | Meaning                                                                 |
| ------ | ------------------------- | ----------------------------------------------------------------------- |
| `400`  | `invalid_body`            | Malformed JSON or an invalid send field.                                |
| `401`  | —                         | Authentication required and missing or wrong, or no credentials stored. |
| `403`  | `browser_request_refused` | Request came from a browser page.                                       |
| `404`  | `not_found`               | No route matches the path and method.                                   |
| `413`  | `body_too_large`          | Send body exceeded the 64 KiB limit.                                    |
| `415`  | `unsupported_media_type`  | Send request is not `application/json`.                                 |
| `429`  | `rate_limited`            | Overall or auth-failure budget exhausted.                               |
| `500`  | `internal_error`          | Unexpected server failure.                                              |
| `502`  | `send_failed`             | The renderer could not queue the send or did not answer in 30 s.        |
| `502`  | `no_renderer`             | The main window is closed.                                              |
| `503`  | `disconnected`            | Focused identity has no radio link, MQTT connection, or sidecar.        |

## curl examples

Replace `PORT` with your **App → Local API** port (default **18765**). With authentication required (omit `-u` when authentication is off):

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/health"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/nodes"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/messages?limit=50"
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:PORT/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from curl","channel":0}'
```

Wrong or missing credentials (when authentication is on) receive **401** with `WWW-Authenticate: Basic`.

## Implementation map

| Area                 | File                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ |
| HTTP server          | `src/main/local-api-server.ts`                                                       |
| IPC + lifecycle      | `src/main/ipc/local-api-handlers.ts` (sibling `local-api-handlers.js` in production) |
| Status bar hook      | `src/renderer/hooks/useLocalApiStatus.ts` (`localApi:status` push)                   |
| Renderer send bridge | `src/renderer/hooks/useLocalApiBridge.ts` (also reports the focused identity)        |
| Scoped reads         | `src/main/local-api-reads.ts`                                                        |
| Route/constants      | `src/shared/hobbyistGapsContracts.ts`                                                |

## See also

- [App settings, launcher, and shortcuts](../settings.md) — where the Local API switch lives.
- [TAK gateway](../tak.md) — another local integration surface, for CoT clients.
- [Reticulum sidecar IPC](../reticulum-sidecar-ipc.md) — the Reticulum engine's own local HTTP API.
