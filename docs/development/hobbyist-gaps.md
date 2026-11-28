# Hobbyist desktop gaps pack

Feature pack tracking identity-scoped Meshtastic/MeshCore history, full device backup/restore, travel/mesh profiles, optional localhost API, wardrive sessions, and site/coverage planning.

Shared IPC and setting constants live in [`src/shared/hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts).

## Status

Workstreams land on `feat/hobbyist-desktop-gaps` and ship as one PR. Fill this page as each area lands.

| Area                   | Notes                                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| Identity DB (MT/MC)    | Schema v56: `identity_id` on MT/MC messages/contacts; hydrate + IPC     |
| Device backup (#548)   | Security → full backup; MeshCore JSON + MT channel pack                 |
| Travel profiles (#810) | Named profiles + header switcher; history without `session:clearData`   |
| Local API (#285)       | Localhost only; auth opt-in (userid/password)                           |
| Wardrive (#405)        | Session track + export                                                  |
| Site planner           | [site-planner.md](site-planner.md) — map tool + GeoJSON overlay persist |

## MeshCom MQTT

Client MQTT **chat ingest** is not part of this pack. MeshCom has no protocol MQTT chat service; see [meshcom.md](meshcom.md#mqtt-connection-panel).
