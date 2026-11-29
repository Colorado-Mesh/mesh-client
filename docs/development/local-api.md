# Local HTTP API (#285)

Mesh Client can expose a small **localhost-only** HTTP API so scripts and companion tools (similar in spirit to the TAK server) can read mesh state and send chat on the **active protocol tab**.

Constants and route paths live in [`src/shared/hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts). Enable the server under **App → Local API**.

## Security defaults

| Setting        | Default                                 |
| -------------- | --------------------------------------- |
| Server enabled | **Off**                                 |
| Authentication | **Required** before the listener starts |
| Bind address   | **127.0.0.1** only (not configurable)   |

Loopback TCP does not identify the desktop OS user. The listener will not start until a **User ID** and **Password** are saved. Passwords must be at least **12** characters (`LOCAL_API_PASSWORD_MIN_LENGTH`). All routes (including health and WebSocket upgrades) require **HTTP Basic** (`Authorization: Basic base64(userid:password)`).

Failed Basic-auth attempts (HTTP and WebSocket upgrades) share a per-minute budget (`LOCAL_API_AUTH_FAILURE_LIMIT_PER_MIN`, default **30**). Exhausted budgets return **429** instead of distinguishable unthrottled **401**s. Overall request rate limiting still applies separately.

Credentials are stored in `secure_secrets` (`localApi:basicAuth`), not in plaintext `app_settings`. IPC status never returns the password. Forgetting credentials while the server is enabled stops the listener.

## Routes

| Method | Path                         | Description                                      |
| ------ | ---------------------------- | ------------------------------------------------ |
| `GET`  | `/api/v1/health`             | App version and whether a radio link is up       |
| `GET`  | `/api/v1/nodes`              | SQLite `nodes` table (newest `last_heard` first) |
| `GET`  | `/api/v1/messages?limit=200` | Recent SQLite messages (`limit` capped at 2000)  |
| `POST` | `/api/v1/messages/send`      | JSON body — send on the active tab identity      |
| `WS`   | `/api/v1/events`             | Optional event stream (hello + pushed events)    |

`POST /api/v1/messages/send` body:

```json
{
  "text": "Hello from curl",
  "channel": 0,
  "toNode": null
}
```

- Returns **503** with `{ "ok": false, "error": "disconnected" }` when the active identity has no RF/MQTT/sidecar path.
- Request body size is capped (see `LOCAL_API_MAX_BODY_BYTES` in contracts).

## curl examples

Replace `PORT` with your App → Local API port (default **18765**).

```bash
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/health"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/nodes"
curl -s -u 'myuser:mypass' "http://127.0.0.1:PORT/api/v1/messages?limit=50"
curl -s -u 'myuser:mypass' -X POST "http://127.0.0.1:PORT/api/v1/messages/send" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from curl","channel":0}'
```

Wrong or missing credentials receive **401** with `WWW-Authenticate: Basic`.

### WebSocket events (optional)

```bash
websocat -u 'myuser:mypass' "ws://127.0.0.1:PORT/api/v1/events"
```

## Implementation map

| Area                 | File                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ |
| HTTP server          | `src/main/local-api-server.ts`                                                       |
| IPC + lifecycle      | `src/main/ipc/local-api-handlers.ts` (sibling `local-api-handlers.js` in production) |
| Renderer send bridge | `src/renderer/hooks/useLocalApiBridge.ts`                                            |
