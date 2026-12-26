# Reticulum Games — Ratspeak parity checklist

Living matrix for [issue #773](https://github.com/Colorado-Mesh/mesh-client/issues/773). Wire protocol is [lrgp-rs](https://github.com/ratspeak/lrgp-rs) (LRGP v1). Product surface reference is Ratspeak:

- `crates/ratspeak-host/src/commands/games.rs` (ratspeak-core)
- `dashboard/static/js/games_tab.js`

Update this file when Games PRs land. `pnpm run update` warns only when a **published** Ratspeak GitHub Release is newer than the `reviewed-ref` pin on the `games-parity` entry in `scripts/update.sh` (bump that pin after review). Tags, `main`, and RCs without a GitHub Release are ignored.

**Last review:** 2026-12-26 (Ratspeak **v2.0.3** / ratspeak-core **v1.0.3** — on-device encryption, optional passcode, and share-sheet only; Games UI blobs and Core `games.rs` unchanged from v2.0.2 / v1.0.2; same LRGP set Tic-Tac-Toe, Chess, and Four in a Row; command surface still `send_game_action` / `get_available_games` / session list+read+delete / resend; no new game types or wire changes. Four in a Row UI still `done`, mesh-client↔mesh-client challenge→accept still `partial`, Ratspeak cross-client still `todo`). Prior: 2026-12-20 (Ratspeak **v2.0.2** / ratspeak-core **v1.0.2** — migration/update wording only; Games UI blobs and Core `games.rs` unchanged from v2.0.1 / v1.0.1; same LRGP set Tic-Tac-Toe, Chess, and Four in a Row; command surface still `send_game_action` / `get_available_games` / session list+read+delete / resend; no new game types or wire changes. Four in a Row UI still `done`, mesh-client↔mesh-client challenge→accept still `partial`, Ratspeak cross-client still `todo`); 2026-12-19 (Ratspeak **v2.0.1** / ratspeak-core **v1.0.1** — Games tab morph/bind polish only; same LRGP set Tic-Tac-Toe, Chess, and Four in a Row; command surface still `send_game_action` / `get_available_games` / session list+read+delete / resend; no new game types or wire changes. Four in a Row UI still `done`, mesh-client↔mesh-client challenge→accept still `partial`, Ratspeak cross-client still `todo`); 2026-11-28 (Ratspeak **v1.1.1** — Games delivery/Activity polish only; no new LRGP game types or wire changes vs v1.1.0); 2026-11-19 (mesh-client ↔ mesh-client Four in a Row challenge→accept wire automated via hub TCP `dual_tcp_four_in_a_row_wire_interop`; play-to-win still blocked by loopback Direct multi-message limits; Ratspeak cross-client row still `todo`); 2026-11-16 (Ratspeak **v1.1.0** — Games API / wire surface reviewed against v1.0.42; Four in a Row UI `done`); 2026-11-08 (v1.0.42); 2026-11-02 (v1.0.37).

Status: `done` | `partial` | `wontfix` | `todo`

## Commands / API

| Ratspeak command          | mesh-client                                           | Status | Notes                                            |
| ------------------------- | ----------------------------------------------------- | ------ | ------------------------------------------------ |
| `send_game_action`        | `POST /api/v1/games/action` + `reticulum:gamesAction` | done   | Direct-preferred send                            |
| `get_available_games`     | `GET /api/v1/games/apps`                              | done   |                                                  |
| `get_all_game_sessions`   | `GET /api/v1/games/sessions`                          | done   | optional `?peer=`                                |
| `get_active_games`        | `GET /api/v1/games/sessions?peer=`                    | done   | peer filter                                      |
| `get_game_session_detail` | `GET /api/v1/games/sessions/:id`                      | done   |                                                  |
| `mark_game_read`          | `POST …/read`                                         | done   |                                                  |
| `delete_game_session`     | `DELETE …/:id`                                        | done   |                                                  |
| `resend_last_game_action` | `POST …/resend`                                       | done   | same envelope/nonce; overlay DB survives restart |

## UI

| Ratspeak UI                         | mesh-client                             | Status | Notes                                                                                                         |
| ----------------------------------- | --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| Games tab                           | Left-rail Games (`Gamepad2`)            | done   | Reticulum-only via `hasLrgpGames`                                                                             |
| Session list filters                | GamesPanel filters                      | done   |                                                                                                               |
| Unread badge                        | session unread + Games tab badge        | done   | tab and rail red pill via `gamesUnread`                                                                       |
| TTT board                           | `TicTacToeBoard`                        | done   |                                                                                                               |
| Chess board                         | `ChessBoard`                            | done   | Captured trays + material pill (FEN-diff); fluid board width                                                  |
| Mobile fullscreen session           | GamesPanel list/detail swap on `md`     | done   | Hide session list while a board is open; back control on small viewports                                      |
| Challenge from contacts             | Peers / Chat DM Challenge               | done   |                                                                                                               |
| Draw / resign                       | session actions                         | done   |                                                                                                               |
| Delivery state / resend             | session `delivery_state` + Resend       | done   | LXMF outbound bridge; chips; Resend on `failed`                                                               |
| Notification route `lrgp:<session>` | `lrgp:` + `lxm://game/<id>` → Games tab | done   | `MeshClientDeepLinkHost` + `openReticulumGameSession`                                                         |
| Optimistic rollback UI              | client backup + restore                 | done   | TTT + Chess optimistic paint; WS/`action_result` rollback                                                     |
| Chess promotion picker              | `ChessBoard` chooser                    | done   | q/r/b/n filtered by `legal_moves`                                                                             |
| Threefold / 50-move claims          | Claim buttons → `draw_offer` `{ r }`    | done   | `3fr` / `50m` when `draw_offer_reason` set                                                                    |
| Win celebration                     | `burstConfetti` on local win            | done   | `confettiBurst.ts` canvas burst; once per `session_id`; reduce-motion aware                                   |
| Four in a Row                       | `FourInARowBoard`                       | done   | 7×6 gravity board; column click sends `{ c }`; optimistic drop + win/draw detection; winning line highlighted |

## Wire interop

| Scenario                                | Status  | Notes                                                                                                                                                |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| mesh-client ↔ mesh-client TTT           | done    |                                                                                                                                                      |
| mesh-client ↔ mesh-client Chess         | done    |                                                                                                                                                      |
| mesh-client ↔ Ratspeak TTT              | done    |                                                                                                                                                      |
| mesh-client ↔ Ratspeak Chess            | done    |                                                                                                                                                      |
| mesh-client ↔ mesh-client Four in a Row | partial | Hub TCP `dual_tcp_four_in_a_row_wire_interop` covers challenge → accept; play-to-win needs multi Direct LXMF (loopback still one-shot per direction) |
| mesh-client ↔ Ratspeak Four in a Row    | todo    | Live gold still required                                                                                                                             |

Manual gold test (Ratspeak + full mesh-client play): two clients on a TCP hub — challenge → accept → play → resign/draw.

## Remaining follow-ups

None for the delivery / envelope / optimistic / Chess promotion+claim track. Envelope bytes live in sidecar companion `games_outbound.db` (not `lrgp-rs` `LrgpStore` schema).

Four in a Row ships with unit + axe coverage, and **mesh-client ↔ mesh-client challenge→accept** is automated in `interop_tcp_tests.rs` (shared TCP hub). Full play-to-win / resign over loopback dual-sidecar is still limited by Direct LXMF delivering only the first message per direction; deepen when that transport gap is fixed. The Ratspeak cross-client row above is still **unverified on a live mesh**. The board follows `lrgp-rs` `SPEC.md` appendix C: 42 cells row-major (`row * 7 + column`), markers `A` (challenger, first) / `B`, local outgoing payload exactly `{ c }` with the sidecar deriving `n`, landing row/cell, and terminal claims.
