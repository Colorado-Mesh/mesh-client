import { useTranslation } from 'react-i18next';

import {
  gamesMetaNum,
  gamesMetaStr,
  isGamesDrawOfferFromOpponent,
  isGamesDrawOfferFromSelf,
} from '@/renderer/lib/reticulum/reticulumGamesMetadata';
import type { GameSession } from '@/shared/games-types';

import { asAppTranslationKey } from '../../lib/i18nKeys';

export interface TicTacToeBoardProps {
  session: GameSession;
  onMove: (cellIndex: number) => void;
  disabled?: boolean;
}

const EMPTY_CELL = '_';

/** LRGP `ttt` app board — 9-char board string, moves sent as `{ i: cellIndex }`. */
export function TicTacToeBoard({ session, onMove, disabled = false }: TicTacToeBoardProps) {
  const { t } = useTranslation();
  const metadata = session.metadata;
  const board = gamesMetaStr(metadata, 'board', '_________');
  const myMarker = gamesMetaStr(metadata, 'my_marker');
  const turn = gamesMetaStr(metadata, 'turn');
  const terminal = gamesMetaStr(metadata, 'terminal');
  const winner = gamesMetaStr(metadata, 'winner');
  const drawOfferedByOpponent = isGamesDrawOfferFromOpponent(session);
  const drawOfferedBySelf = isGamesDrawOfferFromSelf(session);
  const moveCount = gamesMetaNum(metadata, 'move_count');

  const isActive = session.status === 'active';
  const isMyTurn = isActive && turn === session.identity_id;
  const cells = board.padEnd(9, EMPTY_CELL).slice(0, 9).split('');

  let statusText: string;
  if (terminal === 'win') {
    statusText =
      winner === session.identity_id ? t('gamesPanel.ttt.youWon') : t('gamesPanel.ttt.opponentWon');
  } else if (terminal === 'draw') {
    statusText = t('gamesPanel.ttt.draw');
  } else if (!isActive) {
    statusText = t(asAppTranslationKey(`gamesPanel.status.${session.status}`), {
      defaultValue: session.status,
    });
  } else if (isMyTurn) {
    statusText = t('gamesPanel.ttt.yourTurn');
  } else {
    statusText = t('gamesPanel.ttt.opponentTurn');
  }

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="text-ink-100 text-sm">{statusText}</div>
      {myMarker && (
        <div className="text-ink-400 text-xs">
          {t('gamesPanel.ttt.yourMarker', { marker: myMarker })}
          {moveCount > 0 ? ` · ${t('gamesPanel.ttt.moveCount', { count: moveCount })}` : ''}
        </div>
      )}
      <div
        className="grid w-full max-w-[min(100%,18rem)] grid-cols-3 gap-1"
        role="group"
        aria-label={t('gamesPanel.ttt.boardAria')}
      >
        {cells.map((cell, index) => {
          const isEmpty = cell === EMPTY_CELL;
          const cellDisabled = disabled || !isMyTurn || !isEmpty;
          return (
            <button
              key={index}
              type="button"
              className="border-ink-600 bg-ink-800/80 text-ink-100 enabled:hover:bg-ink-700 flex aspect-square w-full items-center justify-center rounded border text-[clamp(1.25rem,6vw,1.5rem)] font-semibold disabled:cursor-default disabled:opacity-70"
              aria-label={
                isEmpty
                  ? t('gamesPanel.ttt.cellEmptyAria', { index: index + 1 })
                  : t('gamesPanel.ttt.cellOccupiedAria', { index: index + 1, marker: cell })
              }
              disabled={cellDisabled}
              onClick={() => {
                onMove(index);
              }}
            >
              {isEmpty ? '' : cell}
            </button>
          );
        })}
      </div>
      {drawOfferedByOpponent && isActive && (
        <div className="text-xs text-orange-300">{t('gamesPanel.drawOfferedBanner')}</div>
      )}
      {drawOfferedBySelf && isActive && (
        <div className="text-xs text-orange-300">{t('gamesPanel.drawOfferWaitingBanner')}</div>
      )}
    </div>
  );
}
