# Hobbyist desktop gaps pack

Feature pack tracking identity-scoped Meshtastic/MeshCore history, full device backup/restore, travel/mesh profiles, optional localhost API, wardrive sessions, and site/coverage planning.

Shared IPC and setting constants live in [`src/shared/hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts).

## Status

Workstreams land on `feat/hobbyist-desktop-gaps` and ship as one PR. Fill this page as each area lands.

| Area                   | Notes                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| Identity DB (MT/MC)    | Schema v56 (+ wardrive tables in v57): MT/MC `identity_id`; hydrate+IPC                                    |
| Device backup (#548)   | Admin → full backup; MeshCore JSON + MT channel pack                                                       |
| Travel profiles (#810) | Named profiles + header switcher; history without `session:clearData`; MQTT prefs/secrets rebind on switch |
| Local API (#285)       | [local-api.md](local-api.md) — localhost HTTP; Basic auth optional (off by default)                        |
| Wardrive (#405)        | [wardrive.md](wardrive.md) — session track, sniffer tags, map export                                       |
| Site planner           | [site-planner.md](site-planner.md) — map tool + GeoJSON overlay persist                                    |

## Clearing data across mesh profiles

MeshCore contact saves and updates, MeshCore message status updates, and the Meshtastic and MeshCore per-profile clears name the mesh profile's `identity_id` and touch only that profile's rows. Outside the runtime they use the active profile's history id when no live identity exists, including when the tab resolves to Home's offline slot under a travel profile (`resolveMtMcDbIdentityId`). **Clear All Local Data** (App panel, Danger Zone) is the exception: it deletes every profile's chat history for the active protocol tab (`db:clearAllProfilesChatHistory`: Meshtastic messages; MeshCore or MeshCom messages and contacts; Reticulum LXMF/RRC messages and destinations), all nodes and every wardrive session, as it did before profiles existed. The per-channel **Clear Messages** keeps its radio and channel-key scope.

## MeshCom MQTT

Client MQTT **chat ingest** is not part of this pack. MeshCom has no protocol MQTT chat service; see [meshcom.md](meshcom.md#mqtt-connection-panel).
