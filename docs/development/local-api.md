# Local HTTP API

Mesh Client can expose a **localhost-only HTTP and WebSocket API** (API v1) so scripts and companion tools can read mesh state and send chat on the **active protocol tab**. It is similar in spirit to the TAK gateway: a local integration surface owned by the desktop app.

Enable the listener under **App → Local API**. Constants and route paths live in [`src/shared/hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts).

This page is the reference for the HTTP surface. It describes every route, request field, response field, and error the current server can return. For implementation detail, see [Implementation map](#implementation-map).

## Concepts and usage

- **Base URL:** `http://127.0.0.1:<port>`. The default port is **18765**.
- **Bind address:** loopback only (`127.0.0.1`); it is not configurable.
- **API version:** `1` (`apiVersion` in `/health` and the WebSocket `hello` frame).
- **Default scope:** reads and sends use the identity the **focused protocol tab** shows. Switching protocol tabs or identities changes the default target.
- **Explicit scope:** pass `identityId` (query parameter on reads, body field on send) to target a known identity from `GET /api/v1/identities`, independent of the focused tab. An identity id is the opaque string the app reports there; unknown ids return `404 identity_not_found`.
- **Transport:** JSON over HTTP. `GET /api/v1/events` upgrades to a WebSocket that sends live domain events with a monotonically increasing per-process `seq`.
- **Versioning:** routes and events are namespaced under `/api/v1`. Treat response objects as additive: a future release may add fields or event types, but existing field names, meanings, and event names stay stable within `/api/v1`. Clients must tolerate unknown fields and unknown event names.
- **No CORS:** the API is for scripts, not browser pages. Browser requests are refused (see [Browsers are refused](#browsers-are-refused)).

### Enable the listener

Open **App → Local API**, then turn on **Enable**. With authentication required, save a user ID and password first; the listener will not start without them.

The enabled flag is saved only after the listener is actually up. If the port is in use (by another program or a second copy of Mesh Client), enabling fails, the API stays off, and Settings names the taken port. The same happens when applying a new port or saving new credentials restarts the listener on a taken port.

If the listener cannot start at launch, the saved flag stays on so the next launch tries again, and Settings shows that the API is on but not listening. While the API is enabled, the status bar shows a Computer indicator (listening = ok, enabled but not listening = warn); clicking it opens **App → Local API**.

## Security and authentication

### Security defaults

| Setting        | Default                              |
| -------------- | ------------------------------------ |
| Server enabled | **Off**                              |
| Authentication | **Off** (operator can require Basic) |
| Bind address   | `127.0.0.1` only (not configurable)  |

Loopback TCP does not identify the desktop OS user. Authentication is **optional**: the operator can enable the listener with or without credentials. When enabled, any admitted client can list all app identities and target any of them (reads, sends, and live events), not only the focused tab; enable Basic authentication if other local users or processes should not have that access.

### HTTP Basic authentication

When **Authentication required** is on, a **User ID** and **Password** must be saved before the listener starts. Every route, including health, identities, and WebSocket upgrades, requires:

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

The refusal happens before authentication and before any rate budget. A page therefore cannot send as the user with Basic credentials the browser has cached, and cannot use up the budgets below.

Response:

```json
{ "ok": false, "error": "browser_request_refused" }
```

curl and Node `fetch` send neither header by default. If your client adds one, remove it. Opening the health URL in a browser is refused too.

`POST /api/v1/messages/send` also requires `Content-Type: application/json` (parameters such as `charset` are allowed). Anything else gets **415** `unsupported_media_type` before the body is read.

### Rate limits

| Budget                                 | Default | Scope                                                       |
| -------------------------------------- | ------- | ----------------------------------------------------------- |
| Overall HTTP and WebSocket requests    | **240** | Per server, rolling minute                                  |
| Accepted chat sends                    | **30**  | Per server, rolling minute; only valid, authenticated sends |
| Failed Basic-auth attempts (HTTP + WS) | **30**  | Per server, rolling minute                                  |

Exhausted overall/auth budgets return **429** `{ "ok": false, "error": "rate_limited" }`. Exhausted send budget returns **429** `{ "ok": false, "error": "send_rate_limited" }` after validation and before the renderer bridge. `LOCAL_API_SEND_RATE_LIMIT_PER_MIN` is **30**.

The auth-failure budget is checked before the password. A local process that sends 30 wrong passwords in a minute locks out every client, the real one included, until the minute passes. A correct password during the lockout also gets **429**, so the lockout does not tell a guesser which attempt was right. Loopback gives no per-client identity to split the budgets by. If your script gets **429**, wait a minute and look for another program on the machine probing the port.

### Request handling order

The server applies checks in this order:

1. Browser-header refusal → **403**.
2. Overall request budget → **429**.
3. Route and method match → **404** if no route matches.
4. Authentication for the matched route → **401**, or **429** when the auth-failure budget is exhausted.
5. Route parameters and target identity validation → **400** / **404**.
6. For `POST /api/v1/messages/send`: content type → body read and validation → target/protocol validation → send budget → renderer bridge.

An unknown path or method consumes the overall request budget but is answered without authentication.

## Endpoints

| Method | Path                    | Purpose                                                  |
| ------ | ----------------------- | -------------------------------------------------------- |
| `GET`  | `/api/v1/health`        | App version, API version, and whether a radio link is up |
| `GET`  | `/api/v1/identities`    | Identities the app knows, focus flag, connection summary |
| `GET`  | `/api/v1/nodes`         | Nodes or contacts of the focused or explicit identity    |
| `GET`  | `/api/v1/messages`      | Recent messages for the focused or explicit identity     |
| `POST` | `/api/v1/messages/send` | Send JSON chat on the focused or explicit identity       |
| `WS`   | `/api/v1/events`        | WebSocket greeting and live events                       |

### GET /api/v1/health

Returns the app version, API version, whether a radio link is up, and whether authentication is enabled.

**Parameters:** none.

**Response `200`:**

```json
{
  "ok": true,
  "apiVersion": 1,
  "version": "1.2.3",
  "connected": true,
  "authEnabled": false
}
```

| Field         | Type    | Description                                                                                                 |
| ------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `ok`          | boolean | Always `true` on success.                                                                                   |
| `apiVersion`  | integer | Local API contract version (`1`).                                                                           |
| `version`     | string  | Running Mesh Client version.                                                                                |
| `connected`   | boolean | True while a Meshtastic or MeshCore radio link is up or the Reticulum sidecar runs. It does not count MQTT. |
| `authEnabled` | boolean | Whether HTTP Basic is required.                                                                             |

`connected` can read `false` while a send over MQTT succeeds.

**Errors:** `401` when authentication is required and missing or wrong, or credentials are missing; `429` when a budget is exhausted.

**Example:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/health"
```

### GET /api/v1/identities

Returns the identity directory the renderer has reported. The list is refreshed as identities, focus, or connection summaries change.

**Parameters:** none.

**Response `200`:**

```json
{
  "ok": true,
  "identities": [
    {
      "identityId": "identity-123",
      "protocol": "meshtastic",
      "displayName": "Home",
      "selfNodeNum": 123456,
      "focused": true,
      "connection": {
        "status": "connected",
        "mqttStatus": "disconnected",
        "connectionType": "ble"
      }
    }
  ]
}
```

| Field                       | Type            | Description                                                                          |
| --------------------------- | --------------- | ------------------------------------------------------------------------------------ |
| `identityId`                | string          | Opaque identity id accepted by `identityId` on other routes.                         |
| `protocol`                  | string          | `meshtastic`, `meshcore`, `meshcom`, or `reticulum`.                                 |
| `displayName`               | string \| null  | Operator label when known.                                                           |
| `selfNodeNum`               | integer \| null | Local node number when known.                                                        |
| `focused`                   | boolean         | True for the identity shown by the focused protocol tab.                             |
| `connection.status`         | string          | Radio link status (for example `connected`, `configured`, `disconnected`).           |
| `connection.mqttStatus`     | string          | MQTT status (for example `connected`, `disconnected`).                               |
| `connection.connectionType` | string \| null  | Active transport type (`ble`, `serial`, `http`, `tcp`, `udp`, `netconsole`) or null. |

Before the renderer reports identities, `identities` is empty. The list is capped at `LOCAL_API_MAX_IDENTITIES` (64), and malformed entries are dropped.

**Errors:** `401`, `429`.

### GET /api/v1/nodes

Returns the nodes or contacts for the focused identity, or an explicit `identityId`.

**Parameters:**

| Name         | In    | Type   | Default | Description                                                    |
| ------------ | ----- | ------ | ------- | -------------------------------------------------------------- |
| `identityId` | query | string | focus   | Target from `/identities`. Unknown → `404 identity_not_found`. |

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
| `identityId` | string \| null   | Target identity ID, or `null` before the renderer has reported a focus.   |
| `protocol`   | string \| null   | `meshtastic`, `meshcore`, `meshcom`, or `reticulum`; `null` before focus. |
| `nodes`      | array of objects | Table rows for the target protocol; newest first.                         |

Before the renderer has reported a focused identity, both `identityId` and `protocol` are `null` and `nodes` is empty when no explicit target was supplied.

Rows are table rows with a fixed column list (`LOCAL_API_COLUMNS` in `local-api-reads.ts`). A column added to a table later is not returned until it is added to that list.

| Focused protocol | `/nodes` reads                                                   |
| ---------------- | ---------------------------------------------------------------- |
| Meshtastic       | `nodes`, every row (the table has no identity column)            |
| MeshCore         | `meshcore_contacts` for the identity, newest `last_advert` first |
| MeshCom          | `meshcom_contacts` under the stable MeshCom slot                 |
| Reticulum        | `reticulum_destinations`, every row (no identity column)         |

Meshtastic and MeshCore also return rows saved before identities existed (an empty `identity_id`) for the offline identity, as their chat views do. Meshtastic `nodes` and Reticulum `reticulum_destinations` have no identity column, so those two routes return every identity's rows even when an explicit `identityId` is supplied.

**Errors:** `400 invalid_identity`, `401`, `404 identity_not_found`, `429`.

**Example:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/nodes?identityId=identity-123"
```

### GET /api/v1/messages

Returns recent chat rows for the focused or explicit identity, newest first, with cursor pagination.

**Parameters:**

| Name         | In    | Type    | Default | Description                                                                 |
| ------------ | ----- | ------- | ------- | --------------------------------------------------------------------------- |
| `identityId` | query | string  | focus   | Target from `/identities`. Unknown → `404 identity_not_found`.              |
| `limit`      | query | integer | `200`   | Maximum rows. Values below `1` clamp to `1`; above `2000` to `2000`.        |
| `cursor`     | query | string  | —       | Opaque `nextCursor` from a previous page. Malformed → `400 invalid_cursor`. |

An unparseable `limit` falls back to the default. `LOCAL_API_MESSAGES_DEFAULT_LIMIT` is **200**; `LOCAL_API_MESSAGES_MAX_LIMIT` is **2000**.

**Response `200`:**

```json
{
  "ok": true,
  "identityId": "identity-123",
  "protocol": "meshcore",
  "messages": [],
  "nextCursor": null
}
```

| Field        | Type             | Description                                                               |
| ------------ | ---------------- | ------------------------------------------------------------------------- |
| `ok`         | boolean          | Always `true` on success.                                                 |
| `identityId` | string \| null   | Target identity ID, or `null` before the renderer has reported a focus.   |
| `protocol`   | string \| null   | `meshtastic`, `meshcore`, `meshcom`, or `reticulum`; `null` before focus. |
| `messages`   | array of objects | Table rows for the target protocol; newest first.                         |
| `nextCursor` | string \| null   | Cursor for the next older page, or `null` when this page is not full.     |

`nextCursor` is returned when a page has exactly `limit` rows; fetching it may return an empty page with `nextCursor: null`. Cursor ordering matches the protocol's chat view, with a stable row-id tie-breaker, so pages never duplicate rows. A cursor is bound to its protocol and identity; reusing it with another identity or protocol returns `400 invalid_cursor`.

| Focused protocol | `/messages` reads                                      |
| ---------------- | ------------------------------------------------------ |
| Meshtastic       | `messages` for the identity, by receipt time           |
| MeshCore         | `meshcore_messages` for the identity, by receipt time  |
| MeshCom          | `meshcom_messages` under the stable MeshCom slot       |
| Reticulum        | `reticulum_messages` for the identity, by receipt time |

MeshCore room posts are rows of `meshcore_messages` and are included. Other tables (RRC rooms, telemetry, position history) are not exposed.

**Errors:** `400 invalid_cursor`, `400 invalid_identity`, `401`, `404 identity_not_found`, `429`.

**Examples:**

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/messages?limit=50"
curl -s -u 'myuser:mypass' "http://127.0.0.1:18765/api/v1/messages?limit=50&cursor=PASTED_NEXT_CURSOR"
```

### POST /api/v1/messages/send

Sends a chat message on the focused identity or an explicit `identityId`. The renderer decides whether that identity can send: an RF link or MQTT for Meshtastic, MeshCore and MeshCom, or the running sidecar for Reticulum. An MQTT-only connection can send.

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
  "toNode": null,
  "identityId": "identity-123"
}
```

| Field           | Type            | Default | Description                                                                                                                                                 |
| --------------- | --------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`          | string          | —       | Message text. Required, non-empty, at most **32,768** characters.                                                                                           |
| `channel`       | integer         | `0`     | Channel index. Must be an integer `>= 0`.                                                                                                                   |
| `toNode`        | integer \| null | `null`  | Numeric node number for a direct message on Meshtastic, MeshCore, or MeshCom. Omit or send `null` to send on `channel`.                                     |
| `identityId`    | string          | focus   | Target identity from `/identities`.                                                                                                                         |
| `toDestination` | string          | —       | Reticulum only: 32 hex-character destination hash (for example from `/nodes`) for an LXMF direct message. Use either `toDestination` or a numeric `toNode`. |

Target rules:

- **Reticulum** accepts either a valid 32-hex `toDestination` or a known numeric `toNode` (not both), and only accepts `channel` `0`. A `toDestination` send validates the hash directly without changing the shared numeric chat registry.
- **Meshtastic, MeshCore, MeshCom** reject `toDestination`.
- Invalid field types or a malformed hash → `400 invalid_body`; an unknown identity → `404 identity_not_found`; a protocol-incompatible target → `400 unsupported_target`; no focused/explicit target → `503 disconnected`.

**Response `200`:**

```json
{
  "ok": true,
  "messageId": "message-id",
  "identityId": "identity-123",
  "protocol": "meshtastic"
}
```

| Field        | Type           | Description                                                                              |
| ------------ | -------------- | ---------------------------------------------------------------------------------------- |
| `ok`         | true           | The renderer accepted the send.                                                          |
| `messageId`  | string         | ID assigned by the renderer. May be absent in a minimal success response.                |
| `identityId` | string \| null | Identity the server bound to this send; compare it with the requested target.            |
| `protocol`   | string \| null | Protocol used for validation; absent on an older listener that ignores targeting fields. |

HTTP success means **accepted/queued**, not delivered. Delivery status changes arrive as `message.updated` events; clients can correlate using the returned `messageId` and the event `messageId`/`packetId`. If the transport renames the store id, the replacement `message.added` event carries `replacesMessageId` linking it to the earlier id.

**Errors:**

| Status | Error                     | Cause                                                                                                                                      |
| ------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `400`  | `invalid_body`            | Malformed JSON, invalid/empty/oversized `text`, negative/fractional `channel`, fractional/negative `toNode`, or malformed `toDestination`. |
| `400`  | `invalid_identity`        | `identityId` is empty, non-string, or too long.                                                                                            |
| `400`  | `unsupported_target`      | Target fields do not match the identity's protocol (for example Reticulum without `toDestination`).                                        |
| `401`  | —                         | Authentication required and missing or wrong. No JSON body; `WWW-Authenticate` is set.                                                     |
| `403`  | `browser_request_refused` | Browser `Origin` or `Sec-Fetch-Site` header.                                                                                               |
| `404`  | `identity_not_found`      | `identityId` is not in the current `/identities` directory.                                                                                |
| `413`  | `body_too_large`          | Body over `LOCAL_API_MAX_BODY_BYTES` (64 KiB).                                                                                             |
| `415`  | `unsupported_media_type`  | `Content-Type` is not JSON.                                                                                                                |
| `429`  | `send_rate_limited`       | Accepted-send budget (`LOCAL_API_SEND_RATE_LIMIT_PER_MIN`, 30/min) is exhausted.                                                           |
| `429`  | `rate_limited`            | Overall or auth-failure budget exhausted.                                                                                                  |
| `502`  | `send_failed`             | The send could not be queued, the renderer did not answer within 30 s, or it failed.                                                       |
| `502`  | `no_renderer`             | The main window is closed.                                                                                                                 |
| `503`  | `disconnected`            | The target identity has no RF link, MQTT connection, or running sidecar.                                                                   |
| `500`  | `internal_error`          | Unexpected server failure.                                                                                                                 |

Bodies over 64 KiB get **413** once the client has finished sending; a body that keeps coming past a further 8 MiB is cut off.

**Example:**

```bash
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:18765/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from curl","channel":0}'
```

### WS /api/v1/events

The WebSocket endpoint authenticates like the HTTP routes, then sends one greeting and streams live events until the client closes or the listener stops.

**Server greeting:**

```json
{ "type": "hello", "ok": true, "apiVersion": 1, "seq": 0 }
```

| Field        | Type    | Description                                                                    |
| ------------ | ------- | ------------------------------------------------------------------------------ |
| `type`       | string  | Always `"hello"`.                                                              |
| `ok`         | boolean | Always `true`.                                                                 |
| `apiVersion` | integer | Local API contract version (`1`).                                              |
| `seq`        | integer | Last event sequence assigned before this connection; resets each server start. |

**Event frame:**

```json
{
  "type": "event",
  "event": "message.added",
  "seq": 1,
  "at": 1700000000000,
  "identityId": "identity-123",
  "protocol": "meshcore",
  "data": { "messageId": "m1", "payload": "hi" }
}
```

| Field        | Type           | Description                                                                                                        |
| ------------ | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `type`       | string         | Always `"event"`.                                                                                                  |
| `event`      | string         | One of the event names below.                                                                                      |
| `seq`        | integer        | Monotonically increasing per server process, including dropped oversized events. Use gaps to detect missed frames. |
| `at`         | integer        | Server epoch milliseconds when the event was published.                                                            |
| `identityId` | string \| null | Event identity, or `null` for directory/focus events.                                                              |
| `protocol`   | string \| null | Event protocol, or `null` for directory/focus events.                                                              |
| `data`       | object         | Event-specific payload (see [Event data model](#event-data-model)).                                                |

**Event catalog:**

| Event                | When                                                                             | `data`                                         |
| -------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- |
| `message.added`      | A live chat row is added (not emitted for bulk DB hydration)                     | `LocalApiMessageEventData`                     |
| `message.updated`    | A live chat row changes status, transport, delivery metadata, or text            | `LocalApiMessageEventData`                     |
| `message.deleted`    | A live chat row is removed or replaced by an id rename                           | `{ messageId }`                                |
| `node.updated`       | A node/contact record changes, coalesced to at most one per 200 ms               | `LocalApiNodeEventData`                        |
| `node.deleted`       | A node/contact record is removed                                                 | `{ nodeId }`                                   |
| `connection.updated` | A connection status, MQTT status, transport, loss flag, or retry attempt changes | `LocalApiConnectionEventData`                  |
| `focus.changed`      | The focused tab identity changes                                                 | `{ identityId, protocol }`                     |
| `identities.changed` | Identity list or directory summaries change                                      | `{ identities: LocalApiIdentityDescriptor[] }` |

Message id renames publish `message.deleted` for the old id followed by `message.added` for the new record with `replacesMessageId` set to the old id. Node records are diffed from the live store and coalesced; the diff does not distinguish bulk hydration from live updates.

**Delivery semantics and backpressure:**

- Events are **live only**; there is no replay. Subscribe first and buffer events, fetch `/identities`, `/nodes`, and `/messages` snapshots, then reconcile buffered events with those snapshots (dedupe by message/revision id). On reconnect, repeat subscribe-first + snapshot; `hello.seq` alone does not cover events between a snapshot and a later subscribe.
- The renderer publishes only while the listener is active. The main process validates and normalizes every event before stamping `seq`/`at` and broadcasting.
- Serialized frames over `LOCAL_API_EVENT_MAX_BYTES` (64 KiB) and renderer events rejected by main validation are dropped and consume a sequence number, so clients see a `seq` gap.
- A subscriber whose outbound buffer exceeds `LOCAL_API_WS_MAX_BUFFERED_BYTES` (512 KiB) is closed with **1013** `Slow consumer` instead of accumulating unbounded memory.
- `seq` resets to `0` each time the listener starts.

**Upgrade errors:** browser requests get **403**; missing/wrong credentials get **401**; exhausted budgets get **429**; more than `maxWsClients` (32) subscribers gets **503**. An upgrade to any other path is closed.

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

## Event data model

Event payload fields are camelCase and bounded; they are distinct from the raw SQLite row columns returned by the REST reads. `null` is used for absent optional values.

### `LocalApiMessageEventData`

| Field                | Type            | Notes                                                                                                   |
| -------------------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `messageId`          | string          | Store message id; matches send `messageId` when present.                                                |
| `replacesMessageId`  | string \| null  | Previous store id when this entry follows a message-id rename; the earlier id was announced as deleted. |
| `senderId`           | integer         | Sender node number (uint32).                                                                            |
| `senderName`         | string \| null  |                                                                                                         |
| `to`                 | integer \| null | Recipient node number; broadcast is `4294967295`.                                                       |
| `payload`            | string          | Message text.                                                                                           |
| `channelIndex`       | integer         | Channel index; direct messages use `-1`.                                                                |
| `timestamp`          | integer         | Sender timestamp in epoch milliseconds.                                                                 |
| `receivedAt`         | integer \| null | Local receipt time in epoch milliseconds.                                                               |
| `packetId`           | integer \| null | Wire packet id when known.                                                                              |
| `status`             | string \| null  | Delivery/queue status.                                                                                  |
| `mqttStatus`         | string \| null  | MQTT delivery status.                                                                                   |
| `receivedVia`        | string \| null  | Transport marker (`rf`, `mqtt`, `both`, …).                                                             |
| `rxHops`             | integer \| null | RF-derived hops.                                                                                        |
| `rxSnr`              | number \| null  |                                                                                                         |
| `rxRssi`             | number \| null  |                                                                                                         |
| `replyTo`            | string \| null  | Reply target id/hash.                                                                                   |
| `replyPreviewText`   | string \| null  |                                                                                                         |
| `replyPreviewSender` | string \| null  |                                                                                                         |
| `roomServerId`       | integer \| null | MeshCore room server node id.                                                                           |
| `localOutbound`      | boolean         | True when this app originated the message.                                                              |
| `viaStoreForward`    | boolean         | Replayed by a Store & Forward server.                                                                   |
| `error`              | string \| null  | Send/queue error text.                                                                                  |
| `meshBeacon`         | string \| null  | JSON Mesh Beacon display metadata (never a PSK).                                                        |

### `LocalApiNodeEventData`

| Field                      | Type            | Notes                                  |
| -------------------------- | --------------- | -------------------------------------- |
| `nodeId`                   | integer         | Node number (uint32).                  |
| `longName`                 | string \| null  |                                        |
| `shortName`                | string \| null  |                                        |
| `hwModel`                  | string \| null  |                                        |
| `role`                     | integer \| null | Protocol numeric role.                 |
| `lastHeardAt`              | integer \| null | Epoch milliseconds.                    |
| `latitude`                 | number \| null  |                                        |
| `longitude`                | number \| null  |                                        |
| `altitude`                 | number \| null  | Metres when reported.                  |
| `batteryLevel`             | number \| null  | Percent.                               |
| `voltage`                  | number \| null  |                                        |
| `snr`                      | number \| null  |                                        |
| `rssi`                     | number \| null  |                                        |
| `hopsAway`                 | integer \| null |                                        |
| `viaMqtt`                  | boolean \| null |                                        |
| `source`                   | string \| null  | `rf`, `mqtt`, or null.                 |
| `favorited`                | boolean         |                                        |
| `onRadio`                  | boolean \| null | Present in the radio contact list.     |
| `reticulumDestinationHash` | string \| null  | Reticulum destination hash when known. |

### `LocalApiConnectionEventData`

| Field              | Type           | Notes                      |
| ------------------ | -------------- | -------------------------- |
| `status`           | string         | Radio link status.         |
| `mqttStatus`       | string         | MQTT status.               |
| `connectionType`   | string \| null | Active transport or null.  |
| `connectionLoss`   | boolean        | Last drop was unexpected.  |
| `reconnectAttempt` | integer        | Current reconnect attempt. |

## Error response shape

Most errors are JSON:

```json
{ "ok": false, "error": "invalid_body" }
```

The exception is **401** authentication failure, which has an empty body and a `WWW-Authenticate: Basic realm="Mesh Client Local API"` header. WebSocket upgrade failures return a raw HTTP status instead of a JSON body.

| Status | Error                     | Meaning                                                                 |
| ------ | ------------------------- | ----------------------------------------------------------------------- |
| `400`  | `invalid_body`            | Malformed JSON or an invalid send field.                                |
| `400`  | `invalid_identity`        | Identity id is empty, non-string, or too long.                          |
| `400`  | `invalid_cursor`          | Message cursor is malformed or belongs to another protocol.             |
| `400`  | `unsupported_target`      | Send fields do not match the target identity's protocol.                |
| `401`  | —                         | Authentication required and missing or wrong, or no credentials stored. |
| `403`  | `browser_request_refused` | Request came from a browser page.                                       |
| `404`  | `not_found`               | No route matches the path and method.                                   |
| `404`  | `identity_not_found`      | Explicit `identityId` is not in the current identity directory.         |
| `413`  | `body_too_large`          | Send body exceeded the 64 KiB limit.                                    |
| `415`  | `unsupported_media_type`  | Send request is not `application/json`.                                 |
| `429`  | `rate_limited`            | Overall or auth-failure budget exhausted.                               |
| `429`  | `send_rate_limited`       | Accepted-chat-send budget exhausted.                                    |
| `500`  | `internal_error`          | Unexpected server failure.                                              |
| `502`  | `send_failed`             | The renderer could not queue the send or did not answer in 30 s.        |
| `502`  | `no_renderer`             | The main window is closed.                                              |
| `503`  | `disconnected`            | Target identity has no radio link, MQTT connection, or sidecar.         |

## Client workflow

A typical companion tool:

1. Check that the listener supports this contract (`GET /api/v1/health` has `apiVersion >= 1`, and `GET /api/v1/identities` exists). An older listener ignores `identityId`/`toDestination` on send, so verify targeting support before relying on it; after a send, confirm the response `identityId`/`protocol` match the requested target (missing fields indicate an older listener).
2. Open `WS /api/v1/events` and buffer incoming events.
3. `GET /api/v1/identities` to discover identities and connection state; `GET /api/v1/nodes?identityId=…` and `GET /api/v1/messages?identityId=…&limit=200` for snapshots, following `nextCursor` for older pages (prefer explicit `identityId` for stable pagination).
4. Reconcile buffered events with the snapshots, then process the live stream; use `seq` gaps to detect frames dropped while the client was slow.
5. `POST /api/v1/messages/send` with `identityId` and either `channel`/`toNode` or Reticulum `toDestination`; correlate the returned `messageId` with `message.added`/`message.updated` delivery changes (follow `replacesMessageId` across renames).

All calls use Basic auth when authentication is required. Do not send browser headers (`Origin`, `Sec-Fetch-Site`).

## curl examples

Replace `PORT` with your **App → Local API** port (default **18765**). With authentication required (omit `-u` when authentication is off):

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/health"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/identities"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/nodes?identityId=identity-123"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/messages?limit=50"
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:PORT/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from curl","channel":0,"identityId":"identity-123"}'
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:PORT/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Reticulum DM","identityId":"rn-identity","toDestination":"0123456789abcdef0123456789abcdef"}'
```

Wrong or missing credentials (when authentication is on) receive **401** with `WWW-Authenticate: Basic`.

## Implementation map

| Area                   | File                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------- |
| HTTP server            | `src/main/local-api-server.ts`                                                        |
| IPC + lifecycle        | `src/main/ipc/local-api-handlers.ts` (sibling `local-api-handlers.js` in production)  |
| Event validation       | `src/main/local-api-events.ts`                                                        |
| Status bar hook        | `src/renderer/hooks/useLocalApiStatus.ts` (`localApi:status` push)                    |
| Renderer send bridge   | `src/renderer/hooks/useLocalApiBridge.ts` (reports focused identity, sends by target) |
| Renderer events hook   | `src/renderer/hooks/useLocalApiEvents.ts` (identity directory + live events)          |
| Event projections      | `src/renderer/lib/localApiEventMappers.ts`                                            |
| Scoped reads + cursors | `src/main/local-api-reads.ts`                                                         |
| Route/constants/DTOs   | `src/shared/hobbyistGapsContracts.ts`                                                 |

## See also

- [App settings, launcher, and shortcuts](../settings.md) — where the Local API switch lives.
- [TAK gateway](../tak.md) — another local integration surface, for CoT clients.
- [Reticulum sidecar IPC](../reticulum-sidecar-ipc.md) — the Reticulum engine's own local HTTP API.
