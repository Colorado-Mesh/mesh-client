import { useCallback, useEffect, useRef, useState } from 'react';

import type { ReachCheckApi, ReachCheckErrorCode } from '@/shared/reachCheck';

import type { MeshcoreChatChannelSource } from '../lib/meshcoreConfiguredChatChannels';
import {
  checkPastedReachCheckKey,
  planReachCheckChannel,
  reachCheckSlotPlan,
} from '../lib/reachCheck/reachCheckChannel';
import { startReachCheckPolling } from '../lib/reachCheck/reachCheckPoller';
import {
  type ReachCheckServerInputError,
  readReachCheckServerInput,
} from '../lib/reachCheck/reachCheckServerInput';
import { useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import { MS_PER_SECOND } from '../lib/timeConstants';
import type { IdentityId } from '../lib/types';
import { useMessageStore } from '../stores/messageStore';

/** How long to wait for an added channel to show up in Chat before giving up. */
export const REACH_CHECK_CHANNEL_WAIT_MS = 10 * MS_PER_SECOND;

export type ReachCheckFlowError =
  | ReachCheckErrorCode
  | 'key-mismatch'
  | 'slots-full'
  | 'send-failed'
  | 'channel-timeout'
  | 'add-failed'
  | 'changed';

export type ReachCheckDialogState =
  | { kind: 'setup'; error?: ReachCheckServerInputError }
  | { kind: 'turnstile'; origin: string; host: string }
  | { kind: 'confirm-add'; name: string; index: number }
  | { kind: 'paste-key'; name: string; error?: 'format' | 'hash' }
  | { kind: 'error'; error: ReachCheckFlowError; retryAfterSeconds?: number; name?: string };

export type ReachCheckDialogAnswer =
  | { kind: 'cancel' }
  | { kind: 'save-server'; url: string }
  | { kind: 'confirm' }
  | { kind: 'paste-key'; hex: string };

export interface UseReachCheckDeps {
  identityId: IdentityId | null;
  /**
   * False while this Chat panel is hidden or its protocol is switching (the composer is disabled).
   * A check in progress then ends quietly: no dialog in a hidden panel, nothing sent.
   */
  active: boolean;
  /** Radio channels with their keys (MeshCore companion). */
  channels: readonly MeshcoreChatChannelSource[];
  /** Channel indexes Chat currently lists; an added channel is selected once it appears here. */
  channelIndexes: readonly number[];
  setChannel: (index: number, name: string, secret: Uint8Array) => Promise<void>;
  selectChannel: (index: number) => void;
  /**
   * Sends like a typed message on that channel (its saved flood scope applies); returns the id.
   * Any wait for the flood scope comes first; `stillWanted` is asked after it, right before the
   * send, and nothing is sent when it answers false.
   */
  sendOnChannel: (
    text: string,
    index: number,
    stillWanted: () => Promise<boolean>,
  ) => Promise<string | undefined>;
  api: ReachCheckApi;
  getServerOrigin: () => string;
  saveServerOrigin: (origin: string) => void;
  startPolling?: (sessionId: string) => void;
}

/**
 * One-click MeshCore reach check: server address, bootstrap, test channel (match, add or paste
 * key), session, send, results entry. Nothing is transmitted before the session exists, and the
 * session is created only once the channel is ready. After every wait the flow checks that the
 * panel is still shown and was not left since the check started (else it ends quietly) and that
 * the same radio still has the planned slot (else it stops with "changed"), so a slot is never
 * written or a code sent on another radio, and coming back to Chat does not revive a left check.
 */
export function useReachCheck(deps: UseReachCheckDeps): {
  busy: boolean;
  dialog: ReachCheckDialogState | null;
  run: () => void;
  answer: (answer: ReachCheckDialogAnswer) => void;
} {
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<ReachCheckDialogState | null>(null);
  const depsRef = useRef(deps);
  const busyRef = useRef(false);
  const answerRef = useRef<((answer: ReachCheckDialogAnswer) => void) | null>(null);
  const channelWaitRef = useRef<{ index: number; resolve: (appeared: boolean) => void } | null>(
    null,
  );
  const mountedRef = useRef(true);
  /** The check in progress; leaving the panel marks it cancelled for good. */
  const checkRef = useRef<{ cancelled: boolean } | null>(null);

  useEffect(() => {
    depsRef.current = deps;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Leaving the panel cancels the check in progress for good (App keeps the panel mounted, so a
  // pending request may answer after the user is back), and answers an open step with Cancel, or
  // closes a final message.
  useEffect(() => {
    if (deps.active) return;
    if (checkRef.current) checkRef.current.cancelled = true;
    const resolve = answerRef.current;
    if (!resolve) return;
    answerRef.current = null;
    resolve({ kind: 'cancel' });
  }, [deps.active]);

  useEffect(() => {
    const wait = channelWaitRef.current;
    if (wait && deps.channelIndexes.includes(wait.index)) {
      channelWaitRef.current = null;
      wait.resolve(true);
    }
  }, [deps.channelIndexes]);

  const ask = useCallback(
    (state: ReachCheckDialogState) =>
      new Promise<ReachCheckDialogAnswer>((resolve) => {
        answerRef.current = resolve;
        setDialog(state);
      }),
    [],
  );

  /** Ends the flow; a final dialog (error, browser check) stays until the user answers it. */
  const finish = useCallback((state: ReachCheckDialogState | null) => {
    busyRef.current = false;
    setBusy(false);
    answerRef.current = state
      ? () => {
          answerRef.current = null;
          setDialog(null);
        }
      : null;
    setDialog(state);
  }, []);

  const waitForChannel = useCallback((index: number) => {
    if (depsRef.current.channelIndexes.includes(index)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (channelWaitRef.current?.index === index) channelWaitRef.current = null;
        resolve(false);
      }, REACH_CHECK_CHANNEL_WAIT_MS);
      channelWaitRef.current = {
        index,
        resolve: (appeared) => {
          clearTimeout(timer);
          resolve(appeared);
        },
      };
    });
  }, []);

  const flow = useCallback(
    async (check: { cancelled: boolean }): Promise<void> => {
      const identityId = depsRef.current.identityId;
      if (!identityId) {
        finish(null);
        return;
      }
      /**
       * False once the panel is hidden or unmounted, and for good once it was left during this
       * check: the flow then ends with no dialog.
       */
      const shown = () => mountedRef.current && depsRef.current.active && !check.cancelled;
      const sameRadio = () => depsRef.current.identityId === identityId;

      let origin = depsRef.current.getServerOrigin();
      if (!origin) {
        let state: ReachCheckDialogState = { kind: 'setup' };
        for (;;) {
          const answer = await ask(state);
          if (answer.kind !== 'save-server') {
            finish(null);
            return;
          }
          const read = readReachCheckServerInput(answer.url);
          if (read.ok && read.origin) {
            origin = read.origin;
            depsRef.current.saveServerOrigin(origin);
            setDialog(null);
            break;
          }
          state = { kind: 'setup', error: read.ok ? 'invalid_url' : read.error };
        }
      }

      const boot = await depsRef.current.api.bootstrap(origin);
      if (!shown()) {
        finish(null);
        return;
      }
      if (!boot.ok) {
        finish({ kind: 'error', error: boot.error });
        return;
      }
      const server = boot.value;
      const plan = await planReachCheckChannel(depsRef.current.channels, server);
      // Planning may derive a hashtag key; the user may have left Chat meanwhile.
      if (!shown()) {
        finish(null);
        return;
      }
      /**
       * The same radio's channels as they are now, read with no wait, so a check made right
       * before a slot write or a send cannot be outrun by a reconnect or resync.
       */
      const slotNow = () =>
        sameRadio() ? reachCheckSlotPlan(depsRef.current.channels, server) : null;
      const readyAt = (slot: number) => {
        const now = slotNow();
        return now?.kind === 'ready' && now.index === slot;
      };
      const freeAt = (slot: number) => {
        const now = slotNow();
        return now?.kind === 'free' && now.index === slot;
      };

      let index: number;
      let added: { name: string; secret: Uint8Array } | null = null;
      if (plan.kind === 'ready') {
        index = plan.index;
      } else if (plan.kind === 'key-mismatch') {
        finish({ kind: 'error', error: 'key-mismatch', name: plan.name });
        return;
      } else if (plan.kind === 'slots-full') {
        finish({ kind: 'error', error: 'slots-full' });
        return;
      } else if (plan.kind === 'add-hashtag') {
        const answer = await ask({ kind: 'confirm-add', name: plan.name, index: plan.index });
        if (answer.kind !== 'confirm') {
          finish(null);
          return;
        }
        index = plan.index;
        added = { name: plan.name, secret: plan.secret };
      } else {
        let state: ReachCheckDialogState = { kind: 'paste-key', name: plan.name };
        for (;;) {
          const answer = await ask(state);
          if (answer.kind !== 'paste-key') {
            finish(null);
            return;
          }
          const checked = checkPastedReachCheckKey(answer.hex, server.channelHash);
          if (checked.ok) {
            added = { name: plan.name, secret: checked.secret };
            break;
          }
          state = { kind: 'paste-key', name: plan.name, error: checked.reason };
        }
        index = plan.index;
      }

      if (added) {
        setDialog(null);
        // Right before the write, with nothing awaited in between: the user may have left, and
        // the slot was chosen before the dialog, so a reconnect or resync may have filled it.
        if (!shown()) {
          finish(null);
          return;
        }
        if (!freeAt(index)) {
          finish({ kind: 'error', error: 'changed' });
          return;
        }
        try {
          await depsRef.current.setChannel(index, added.name, added.secret);
        } catch (e: unknown) {
          console.debug('[useReachCheck] add channel failed', e instanceof Error ? e.message : e);
          finish(shown() ? { kind: 'error', error: 'add-failed', name: added.name } : null);
          return;
        }
        const appeared = await waitForChannel(index);
        if (!shown()) {
          finish(null);
          return;
        }
        if (!appeared) {
          finish({ kind: 'error', error: 'channel-timeout' });
          return;
        }
      }
      // An index alone could be another radio's slot by now: the same radio must have the test
      // channel there before it is selected, the browser step offered or a session created.
      if (!readyAt(index)) {
        finish({ kind: 'error', error: 'changed' });
        return;
      }
      depsRef.current.selectChannel(index);

      if (server.turnstileRequired) {
        finish({ kind: 'turnstile', origin, host: new URL(origin).hostname });
        return;
      }

      const created = await depsRef.current.api.createSession(origin);
      // The send goes out on whichever radio and slot are current, so both must still be the plan.
      const readyToSend = created.ok && readyAt(index);
      if (!shown()) {
        finish(null);
        return;
      }
      if (!created.ok) {
        finish(
          created.retryAfterSeconds === undefined
            ? { kind: 'error', error: created.error }
            : { kind: 'error', error: created.error, retryAfterSeconds: created.retryAfterSeconds },
        );
        return;
      }
      const session = created.value;
      if (!readyToSend) {
        finish({ kind: 'error', error: 'changed' });
        return;
      }
      // The send may wait for the flood scope (another scoped send, or this channel's saved scope),
      // so the same checks run again after that wait, right before the code goes out.
      // The session must also still be open: the wait can outlast its deadline.
      const refusal: { reason: 'hidden' | 'changed' | 'expired' | null } = { reason: null };
      const stillWanted = () => {
        if (!shown()) {
          refusal.reason = 'hidden';
          return Promise.resolve(false);
        }
        if (!readyAt(index)) {
          refusal.reason = 'changed';
          return Promise.resolve(false);
        }
        // A session the server already reports finished takes no code, whatever its deadline.
        if (
          session.status === 'expired' ||
          session.status === 'exhausted' ||
          Date.now() >= session.expiresAt
        ) {
          refusal.reason = 'expired';
          return Promise.resolve(false);
        }
        return Promise.resolve(true);
      };
      let messageId: string | undefined;
      try {
        messageId = await depsRef.current.sendOnChannel(session.code, index, stillWanted);
      } catch (e: unknown) {
        console.debug('[useReachCheck] send failed', e instanceof Error ? e.message : e);
        messageId = undefined;
      }
      // The send can return after the radio already refused it (a saved flood scope is restored
      // after the radio's answer), so a failed message gets no results line and no polling.
      const sendFailed =
        messageId != null &&
        useMessageStore.getState().messages[identityId]?.[messageId]?.status === 'failed';
      if (!messageId || sendFailed) {
        // No dialog for a check the user left, whether the send was refused or failed after it.
        const error = refusal.reason === 'changed' ? 'changed' : 'send-failed';
        finish(refusal.reason === 'hidden' || !shown() ? null : { kind: 'error', error });
        return;
      }
      useReachCheckStore.getState().start(identityId, messageId, {
        origin,
        sessionId: session.id,
        code: session.code,
        session,
        state: 'polling',
        startedAt: Date.now(),
      });
      (depsRef.current.startPolling ?? startReachCheckPolling)(session.id);
      finish(null);
    },
    [ask, finish, waitForChannel],
  );

  const run = useCallback(() => {
    // An inactive panel (hidden, or a protocol switch pending) starts nothing.
    if (busyRef.current || !depsRef.current.active) return;
    busyRef.current = true;
    setBusy(true);
    const check = { cancelled: false };
    checkRef.current = check;
    void flow(check).catch((e: unknown) => {
      console.debug('[useReachCheck] flow failed', e instanceof Error ? e.message : e);
      finish(
        mountedRef.current && depsRef.current.active && !check.cancelled
          ? { kind: 'error', error: 'network' }
          : null,
      );
    });
  }, [finish, flow]);

  const answer = useCallback((value: ReachCheckDialogAnswer) => {
    const resolve = answerRef.current;
    if (!resolve) return;
    answerRef.current = null;
    resolve(value);
  }, []);

  return { busy, dialog, run, answer };
}
