import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmModal } from '@/renderer/components/ConfirmModal';
import { DeliveryStatusBadgeFrame } from '@/renderer/components/DeliveryStatusBadgeFrame';
import { ChessBoard } from '@/renderer/components/games/ChessBoard';
import { FourInARowBoard } from '@/renderer/components/games/FourInARowBoard';
import { TicTacToeBoard } from '@/renderer/components/games/TicTacToeBoard';
import { DocsSiteLink } from '@/renderer/components/ui/DocsSiteLink';
import {
  burstConfetti,
  type ConfettiBurstOptions,
  shouldSkipConfetti,
} from '@/renderer/lib/confettiBurst';
import {
  gamesMetaStr,
  isGamesDrawOfferFromOpponent,
  isGamesDrawOfferFromSelf,
  isGamesSessionInitiator,
  isGamesWinForSelf,
} from '@/renderer/lib/reticulum/reticulumGamesMetadata';
import {
  deleteGamesSession,
  markGamesSessionRead,
  refreshGamesApps,
  refreshGamesSessions,
  refreshGamesStatus,
  resendGamesAction,
  sendGamesAction,
  sendGamesChallenge,
} from '@/renderer/lib/reticulum/reticulumGamesSession';
import { resolveReticulumRemoteHashLabel } from '@/renderer/lib/reticulumVoiceRemoteLabel';
import { useReticulumGamesStore } from '@/renderer/stores/reticulumGamesStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';
import { RETICULUM_GAMES_DOCS_URL } from '@/shared/docsSite';
import {
  GAMES_CHALLENGE_APPS,
  GAMES_CMD,
  GAMES_DRAW_CLAIM,
  type GamesAppId,
  type GameSession,
  isGamesDeliveryInFlight,
} from '@/shared/games-types';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { buttonClassName } from './ui/Button';
import { INPUT_BOX_SM_CLASS, SELECT_BOX_SM_CLASS } from './ui/formClasses';
import { SegmentedControl } from './ui/SegmentedControl';

export interface GamesPanelProps {
  isActive: boolean;
}

type GamesFilter = 'all' | 'active' | 'pending' | 'completed';

const GAMES_FILTERS: GamesFilter[] = ['all', 'active', 'pending', 'completed'];
const COMPLETED_STATUSES = new Set(['completed', 'expired', 'declined']);
/** Delay before retrying a win celebration that was skipped because a burst was already animating. */
export const CELEBRATION_RETRY_MS = 400;

function matchesFilter(session: GameSession, filter: GamesFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return session.status === 'active';
  if (filter === 'pending') return session.status === 'pending';
  return COMPLETED_STATUSES.has(session.status);
}

function sessionPeerLabel(session: GameSession): string {
  const hash = session.contact_hash?.trim();
  if (!hash) return session.session_id.slice(0, 8);
  return resolveReticulumRemoteHashLabel(hash);
}

/** Confetti origin/palette for a win, centered on the board element when measurable. */
function winCelebrationOptions(
  session: GameSession,
  boardEl: HTMLElement | null,
): ConfettiBurstOptions {
  const opts: ConfettiBurstOptions =
    session.app_id === 'chess'
      ? {
          count: 72,
          duration: 1900,
          colors: ['#d4bc9e', '#9b8365', '#d4a72c', '#86efac', '#0e9aa7'],
        }
      : { count: 48, duration: 1600 };
  const rect = boardEl?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    opts.x = rect.left + rect.width / 2;
    opts.y = rect.top + rect.height / 2.4;
  }
  return opts;
}

function GamesPanel({ isActive }: GamesPanelProps) {
  const { t } = useTranslation();
  const sessions = useReticulumGamesStore((s) => s.sessions);
  const selectedSessionId = useReticulumGamesStore((s) => s.selectedSessionId);
  const actionBusy = useReticulumGamesStore((s) => s.actionBusy);
  const lastActionResult = useReticulumGamesStore((s) => s.lastActionResult);
  const selectSession = useReticulumGamesStore((s) => s.selectSession);
  // Re-resolve opponent labels when peer/contact names arrive or change (paused while parked).
  useReticulumPeerStore((s) => (isActive ? s.peersRevision : -1));

  const [filter, setFilter] = useState<GamesFilter>('all');
  const [challengeHash, setChallengeHash] = useState('');
  const [challengeApp, setChallengeApp] = useState<GamesAppId>('ttt');
  const [confirmResignSessionId, setConfirmResignSessionId] = useState<string | null>(null);
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const confirmResign =
    confirmResignSessionId !== null && confirmResignSessionId === selectedSessionId;
  const confirmDelete =
    confirmDeleteSessionId !== null && confirmDeleteSessionId === selectedSessionId;
  const boardWrapRef = useRef<HTMLDivElement>(null);
  const celebratedWinsRef = useRef<Set<string>>(new Set());
  const celebrationRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped to re-run the celebration effect after an in-flight burst finishes (retry a win that
  // was selected while confetti for an earlier win was still animating).
  const [celebrationRetryTick, setCelebrationRetryTick] = useState(0);

  useEffect(() => {
    if (!isActive) return;
    void refreshGamesStatus();
    void refreshGamesApps();
    void refreshGamesSessions();
  }, [isActive]);

  const selectedSession = useMemo(
    () => sessions.find((row) => row.session_id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  useEffect(() => {
    if (isActive && selectedSession && selectedSession.unread > 0) {
      void markGamesSessionRead(selectedSession.session_id);
    }
  }, [isActive, selectedSession]);

  // One-shot confetti when the viewed session is a completed local win. Deduped per session_id so
  // re-renders / re-selection do not re-fire. A win is only recorded as celebrated once a burst
  // actually starts (or is intentionally skipped under reduced motion); if a burst is already
  // animating (single-flight), the win is retried after that burst finishes so a second win
  // selected mid-celebration is not silently dropped.
  useEffect(() => {
    if (!isActive || !selectedSession) return;
    if (!isGamesWinForSelf(selectedSession)) return;
    const sessionId = selectedSession.session_id;
    if (celebratedWinsRef.current.has(sessionId)) return;

    // Reduced motion: the burst is intentionally suppressed, so mark celebrated (don't retry).
    if (shouldSkipConfetti()) {
      celebratedWinsRef.current.add(sessionId);
      return;
    }

    const started = burstConfetti(winCelebrationOptions(selectedSession, boardWrapRef.current));
    if (started) {
      celebratedWinsRef.current.add(sessionId);
      return;
    }

    // A burst is already in flight — retry once it finishes.
    if (celebrationRetryTimerRef.current) return;
    celebrationRetryTimerRef.current = setTimeout(() => {
      celebrationRetryTimerRef.current = null;
      setCelebrationRetryTick((n) => n + 1);
    }, CELEBRATION_RETRY_MS);
  }, [isActive, selectedSession, celebrationRetryTick]);

  useEffect(
    () => () => {
      if (celebrationRetryTimerRef.current) {
        clearTimeout(celebrationRetryTimerRef.current);
        celebrationRetryTimerRef.current = null;
      }
    },
    [],
  );

  const filteredSessions = useMemo(
    () => sessions.filter((row) => matchesFilter(row, filter)),
    [sessions, filter],
  );

  async function handleSendChallenge() {
    const ok = await sendGamesChallenge(challengeHash, challengeApp);
    if (ok) setChallengeHash('');
  }

  function handleMove(payload: Record<string, unknown>) {
    if (!selectedSession) return;
    const optimistic =
      selectedSession.app_id === 'chess' && typeof payload.m === 'string'
        ? { kind: 'chess' as const, uci: payload.m }
        : selectedSession.app_id === 'ttt' && typeof payload.i === 'number'
          ? { kind: 'ttt' as const, cellIndex: payload.i }
          : selectedSession.app_id === 'four_in_a_row' && typeof payload.c === 'number'
            ? { kind: 'four_in_a_row' as const, column: payload.c }
            : undefined;
    void sendGamesAction({
      destHash: selectedSession.contact_hash,
      appId: selectedSession.app_id,
      command: GAMES_CMD.MOVE,
      sessionId: selectedSession.session_id,
      payload,
      optimistic,
    });
  }

  function handleCommand(command: string, payload?: Record<string, unknown>) {
    if (!selectedSession) return;
    void sendGamesAction({
      destHash: selectedSession.contact_hash,
      appId: selectedSession.app_id,
      command,
      sessionId: selectedSession.session_id,
      payload,
    });
  }

  const showResend =
    selectedSession != null &&
    (selectedSession.delivery_state === 'failed' ||
      (lastActionResult != null &&
        !lastActionResult.ok &&
        lastActionResult.session_id === selectedSession.session_id));
  const drawOfferedByOpponent = selectedSession
    ? isGamesDrawOfferFromOpponent(selectedSession)
    : false;
  const drawOfferedBySelf = selectedSession ? isGamesDrawOfferFromSelf(selectedSession) : false;
  const drawPending = drawOfferedByOpponent || drawOfferedBySelf;
  const drawClaimReason =
    selectedSession?.app_id === 'chess'
      ? gamesMetaStr(selectedSession.metadata, 'draw_offer_reason')
      : '';
  const boardDisabled = actionBusy || isGamesDeliveryInFlight(selectedSession?.delivery_state);

  function deliveryChip(session: GameSession): { label: string; color: string } | null {
    const state = session.delivery_state;
    if (!state || state === 'idle' || state === 'delivered') return null;
    if (state === 'pending' || state === 'sending') {
      return { label: t('gamesPanel.delivery.sending'), color: 'text-cyan-300' };
    }
    if (state === 'propagating') {
      return { label: t('gamesPanel.delivery.propagating'), color: 'text-orange-300' };
    }
    if (state === 'propagated') {
      return { label: t('gamesPanel.delivery.propagated'), color: 'text-orange-200/70' };
    }
    if (state === 'failed') {
      return { label: t('gamesPanel.delivery.failed'), color: 'text-red-300' };
    }
    return null;
  }

  const detailOpen = Boolean(selectedSession);

  return (
    <div data-panel-anchor="Games" className="text-ink-100 flex h-full min-h-0 w-full min-w-0">
      <aside
        className={`bg-deep-black border-ink-800 flex w-full shrink-0 flex-col border-r md:w-72 ${
          detailOpen ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="border-ink-800 border-b p-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-ink-100 text-sm font-semibold">{t('gamesPanel.title')}</h2>
            <DocsSiteLink href={RETICULUM_GAMES_DOCS_URL} />
          </div>
          <SegmentedControl
            className="mt-2"
            size="sm"
            aria-label={t('gamesPanel.title')}
            value={filter}
            onChange={setFilter}
            options={GAMES_FILTERS.map((f) => ({ value: f, label: t(`gamesPanel.filters.${f}`) }))}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {filteredSessions.length === 0 ? (
            <div className="text-ink-400 p-3 text-xs">{t('gamesPanel.noSessions')}</div>
          ) : (
            <ul>
              {filteredSessions.map((session) => (
                <li key={session.session_id}>
                  <button
                    type="button"
                    className={`border-ink-800 hover:bg-ink-800/60 flex w-full items-center gap-2 border-b px-3 py-2 text-left text-xs ${
                      selectedSessionId === session.session_id
                        ? 'border-bright-green bg-sidebar-active-bg border-l-2'
                        : ''
                    }`}
                    aria-label={t('gamesPanel.sessionRowAria', {
                      app: t(asAppTranslationKey(`gamesPanel.apps.${session.app_id}`), {
                        defaultValue: session.app_id,
                      }),
                      peer: sessionPeerLabel(session),
                    })}
                    onClick={() => {
                      selectSession(session.session_id);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      <span className="text-ink-100 font-medium">
                        {t(asAppTranslationKey(`gamesPanel.apps.${session.app_id}`), {
                          defaultValue: session.app_id,
                        })}
                      </span>
                      <span className="text-ink-400 ml-1">{sessionPeerLabel(session)}</span>
                    </span>
                    <span className="text-ink-400">
                      {t(asAppTranslationKey(`gamesPanel.status.${session.status}`), {
                        defaultValue: session.status,
                      })}
                    </span>
                    {session.unread > 0 && (
                      <span
                        className="text-2xs rounded-full bg-red-600 px-1.5 text-white"
                        aria-label={t('gamesPanel.unreadBadgeAria', { count: session.unread })}
                      >
                        {session.unread}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-ink-700 border-t p-3">
          <h3 className="text-ink-200 mb-1 text-xs font-semibold">
            {t('gamesPanel.newChallenge')}
          </h3>
          <input
            type="text"
            className={`${INPUT_BOX_SM_CLASS} w-full`}
            placeholder={t('gamesPanel.peerHashPlaceholder')}
            aria-label={t('gamesPanel.peerHashAria')}
            value={challengeHash}
            onChange={(e) => {
              setChallengeHash(e.target.value);
            }}
          />
          <div className="mt-2 flex items-center gap-2">
            <select
              className={SELECT_BOX_SM_CLASS}
              aria-label={t('gamesPanel.selectAppAria')}
              value={challengeApp}
              onChange={(e) => {
                setChallengeApp(e.target.value as GamesAppId);
              }}
            >
              {GAMES_CHALLENGE_APPS.map((appId) => (
                <option key={appId} value={appId}>
                  {t(`gamesPanel.apps.${appId}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={buttonClassName('primary', 'sm', 'flex-1')}
              aria-label={t('gamesPanel.sendChallengeAria')}
              disabled={actionBusy || !challengeHash.trim()}
              onClick={() => void handleSendChallenge()}
            >
              {t('gamesPanel.sendChallenge')}
            </button>
          </div>
          <p className="text-label text-ink-400 mt-2 leading-snug">
            {t('gamesPanel.idleExpiryNotice')}
          </p>
        </div>
      </aside>
      <main
        className={`min-w-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-4 md:p-6 ${
          detailOpen ? 'flex' : 'hidden md:flex'
        }`}
      >
        {!selectedSession ? (
          <div className="text-ink-400 text-sm">{t('gamesPanel.selectSessionPrompt')}</div>
        ) : (
          <>
            <div className="flex w-full max-w-[min(100%,28rem)] items-center gap-2 md:hidden">
              <button
                type="button"
                className="text-xs text-sky-400 underline-offset-2 hover:underline"
                aria-label={t('gamesPanel.backToListAria')}
                onClick={() => {
                  selectSession(null);
                }}
              >
                {t('gamesPanel.backToList')}
              </button>
            </div>
            <div className="text-ink-400 text-xs">
              {t('gamesPanel.opponentLabel', { peer: sessionPeerLabel(selectedSession) })}
            </div>
            {(() => {
              const chip = deliveryChip(selectedSession);
              return chip ? (
                <DeliveryStatusBadgeFrame
                  label={chip.label}
                  icon={selectedSession.delivery_state === 'failed' ? '!' : '…'}
                  colorClass={chip.color}
                  tooltip={chip.label}
                />
              ) : null;
            })()}
            <div
              ref={boardWrapRef}
              className="flex w-full max-w-[min(100%,28rem)] flex-col items-center"
            >
              {selectedSession.app_id === 'chess' ? (
                <ChessBoard
                  key={selectedSession.session_id}
                  session={selectedSession}
                  disabled={boardDisabled}
                  onMove={(m) => {
                    handleMove({ m });
                  }}
                />
              ) : selectedSession.app_id === 'four_in_a_row' ? (
                <FourInARowBoard
                  session={selectedSession}
                  disabled={boardDisabled}
                  onMove={(c) => {
                    handleMove({ c });
                  }}
                />
              ) : (
                <TicTacToeBoard
                  session={selectedSession}
                  disabled={boardDisabled}
                  onMove={(i) => {
                    handleMove({ i });
                  }}
                />
              )}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {selectedSession.status === 'pending' &&
                !isGamesSessionInitiator(selectedSession) && (
                  <>
                    <button
                      type="button"
                      className="rounded bg-green-700 px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                      aria-label={t('gamesPanel.acceptAria')}
                      disabled={actionBusy}
                      onClick={() => {
                        handleCommand(GAMES_CMD.ACCEPT);
                      }}
                    >
                      {t('gamesPanel.accept')}
                    </button>
                    <button
                      type="button"
                      className="rounded bg-red-800 px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                      aria-label={t('gamesPanel.declineAria')}
                      disabled={actionBusy}
                      onClick={() => {
                        handleCommand(GAMES_CMD.DECLINE);
                      }}
                    >
                      {t('gamesPanel.decline')}
                    </button>
                  </>
                )}
              {selectedSession.status === 'active' && (
                <>
                  <button
                    type="button"
                    className="rounded bg-red-900/80 px-3 py-1 text-xs font-medium text-red-100 disabled:opacity-50"
                    aria-label={t('gamesPanel.resignAria')}
                    disabled={actionBusy}
                    onClick={() => {
                      setConfirmResignSessionId(selectedSession.session_id);
                    }}
                  >
                    {t('gamesPanel.resign')}
                  </button>
                  {drawOfferedByOpponent ? (
                    <>
                      <button
                        type="button"
                        className={buttonClassName('primary', 'sm')}
                        aria-label={t('gamesPanel.acceptDrawAria')}
                        disabled={actionBusy}
                        onClick={() => {
                          handleCommand(GAMES_CMD.DRAW_ACCEPT);
                        }}
                      >
                        {t('gamesPanel.acceptDraw')}
                      </button>
                      <button
                        type="button"
                        className="border-ink-600 text-ink-300 hover:bg-ink-800/60 rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                        aria-label={t('gamesPanel.declineDrawAria')}
                        disabled={actionBusy}
                        onClick={() => {
                          handleCommand(GAMES_CMD.DRAW_DECLINE);
                        }}
                      >
                        {t('gamesPanel.declineDraw')}
                      </button>
                    </>
                  ) : drawPending ? null : drawClaimReason === GAMES_DRAW_CLAIM.THREEFOLD ? (
                    <button
                      type="button"
                      className="border-ink-600 text-ink-300 hover:bg-ink-800/60 rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                      aria-label={t('gamesPanel.claimThreefoldAria')}
                      disabled={actionBusy}
                      onClick={() => {
                        handleCommand(GAMES_CMD.DRAW_OFFER, { r: GAMES_DRAW_CLAIM.THREEFOLD });
                      }}
                    >
                      {t('gamesPanel.claimThreefold')}
                    </button>
                  ) : drawClaimReason === GAMES_DRAW_CLAIM.FIFTY_MOVE ? (
                    <button
                      type="button"
                      className="border-ink-600 text-ink-300 hover:bg-ink-800/60 rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                      aria-label={t('gamesPanel.claimFiftyMoveAria')}
                      disabled={actionBusy}
                      onClick={() => {
                        handleCommand(GAMES_CMD.DRAW_OFFER, { r: GAMES_DRAW_CLAIM.FIFTY_MOVE });
                      }}
                    >
                      {t('gamesPanel.claimFiftyMove')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="border-ink-600 text-ink-300 hover:bg-ink-800/60 rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                      aria-label={t('gamesPanel.offerDrawAria')}
                      disabled={actionBusy}
                      onClick={() => {
                        handleCommand(GAMES_CMD.DRAW_OFFER);
                      }}
                    >
                      {t('gamesPanel.offerDraw')}
                    </button>
                  )}
                </>
              )}
              {showResend && (
                <button
                  type="button"
                  className="rounded bg-cyan-800 px-3 py-1 text-xs font-medium text-cyan-50 disabled:opacity-50"
                  aria-label={t('gamesPanel.resendAria')}
                  disabled={actionBusy}
                  onClick={() => void resendGamesAction(selectedSession.session_id)}
                >
                  {t('gamesPanel.resend')}
                </button>
              )}
              <button
                type="button"
                className="border-ink-600 text-ink-400 hover:bg-ink-800/60 rounded border px-3 py-1 text-xs font-medium disabled:opacity-50"
                aria-label={t('gamesPanel.deleteSessionAria')}
                disabled={actionBusy}
                onClick={() => {
                  setConfirmDeleteSessionId(selectedSession.session_id);
                }}
              >
                {t('gamesPanel.deleteSession')}
              </button>
            </div>
          </>
        )}
      </main>
      {confirmResign && selectedSession && (
        <ConfirmModal
          title={t('gamesPanel.resignConfirmTitle')}
          message={t('gamesPanel.resignConfirmMessage')}
          confirmLabel={t('gamesPanel.resign')}
          danger
          onCancel={() => {
            setConfirmResignSessionId(null);
          }}
          onConfirm={() => {
            setConfirmResignSessionId(null);
            handleCommand(GAMES_CMD.RESIGN);
          }}
        />
      )}
      {confirmDelete && selectedSession && (
        <ConfirmModal
          title={t('gamesPanel.deleteConfirmTitle')}
          message={t('gamesPanel.deleteConfirmMessage')}
          confirmLabel={t('gamesPanel.deleteSession')}
          danger
          onCancel={() => {
            setConfirmDeleteSessionId(null);
          }}
          onConfirm={() => {
            setConfirmDeleteSessionId(null);
            void deleteGamesSession(selectedSession.session_id);
          }}
        />
      )}
    </div>
  );
}

export default memo(GamesPanel);
