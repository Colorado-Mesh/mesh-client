import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshcoreCompanionCliActions } from '@/renderer/hooks/meshcore/useMeshcoreCompanionCli';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  formatMeshcoreCompanionCliForLog,
  isMeshcoreCompanionSensitiveCommand,
} from '@/renderer/lib/meshcore/meshcoreCompanionCli';
import { meshcoreCliReplyNeedsReboot } from '@/renderer/lib/meshcore/meshcoreCompanionSettings';
import { translateMeshcoreUserMessage } from '@/renderer/lib/meshcore/meshcoreMessageI18n';

import { ConfirmModal } from './ConfirmModal';
import { INPUT_CLASS } from './ui/formClasses';

const MAX_TERMINAL_ENTRIES = 500;
const QUICK_COMMANDS = [
  'ver',
  'board',
  'get name',
  'get radio',
  'get dutycycle',
  'get agc.reset.interval',
  'get path.hash.mode',
] as const;

interface TerminalEntry {
  id: number;
  kind: 'sent' | 'received' | 'error';
  text: string;
}

export interface MeshCoreTerminalProps {
  cli: MeshcoreCompanionCliActions;
  disabled: boolean;
  /** False while another panel is active; preserves transcript without stealing focus. */
  active?: boolean;
  selfName?: string | null;
  firmwareVersion?: string | null;
}

/** Dedicated MeshCore companion terminal tab. Never renders device-local command traffic as a DM. */
export function MeshCoreTerminal({
  cli,
  disabled,
  active = true,
  selfName,
  firmwareVersion,
}: MeshCoreTerminalProps) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<'reboot' | 'poweroff' | null>(null);
  const [rebootPending, setRebootPending] = useState(false);
  const nextId = useRef(1);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef(active);
  const focusInput = () => {
    if (!activeRef.current) return;
    queueMicrotask(() => {
      if (activeRef.current) inputRef.current?.focus();
    });
  };

  useEffect(() => {
    activeRef.current = active;
    if (active && !disabled) {
      inputRef.current?.focus();
    } else if (document.activeElement === inputRef.current) {
      inputRef.current?.blur();
    }
  }, [active, disabled]);

  const push = (kind: TerminalEntry['kind'], text: string) => {
    setEntries((prev) =>
      [...prev, { id: nextId.current++, kind, text }].slice(-MAX_TERMINAL_ENTRIES),
    );
  };
  const display = (command: string) =>
    isMeshcoreCompanionSensitiveCommand(command)
      ? formatMeshcoreCompanionCliForLog(command)
      : command;
  const exportTranscript = () => {
    const body = entries
      .map((entry) => (entry.kind === 'sent' ? `> ${entry.text}` : entry.text))
      .join('\n');
    const blob = new Blob([body + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meshcore-terminal-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const runCommand = async (override?: string) => {
    const command = (override ?? input).trim();
    if (!command || busy || disabled) return;
    const lower = command.toLowerCase();
    if (lower === '.clear') {
      setEntries([]);
      setInput('');
      focusInput();
      return;
    }
    if (lower === '.help' || lower === 'help') {
      push('received', t('meshcoreCompanionCli.terminalLocalHelp'));
      setInput('');
      focusInput();
      return;
    }
    if (lower === '.export') {
      exportTranscript();
      setInput('');
      focusInput();
      return;
    }
    if (command.startsWith('.')) {
      push('error', t('meshcoreCompanionCli.terminalUnknownLocal', { command }));
      focusInput();
      return;
    }
    if (lower === 'reboot') {
      setPendingConfirm('reboot');
      return;
    }
    if (lower === 'poweroff' || lower === 'shutdown') {
      setPendingConfirm('poweroff');
      return;
    }
    setBusy(true);
    setHistory((prev) => (prev.at(-1) === command ? prev : [...prev, command].slice(-200)));
    setHistoryIndex(-1);
    push('sent', display(command));
    try {
      const result = await cli.run(command);
      push('received', isMeshcoreCompanionSensitiveCommand(command) ? '[redacted]' : result.reply);
      if (meshcoreCliReplyNeedsReboot(result.reply)) setRebootPending(true);
      if (override == null) setInput('');
    } catch (e: unknown) {
      const raw =
        e instanceof Error ? e.message : typeof e === 'string' ? e : errLikeToLogString(e);
      const message = isMeshcoreCompanionSensitiveCommand(command)
        ? t('meshcoreCompanionCli.actionFailed')
        : translateMeshcoreUserMessage(t, raw);
      console.warn('mcL0452 [MeshCoreTerminal] terminal command failed ' + errLikeToLogString(e));
      push('error', message);
    } finally {
      setBusy(false);
      focusInput();
    }
  };

  const confirmPending = async () => {
    const action = pendingConfirm;
    if (!action) return;
    setPendingConfirm(null);
    const command = action === 'reboot' ? 'reboot' : 'poweroff';
    setBusy(true);
    push('sent', command);
    try {
      if (action === 'reboot') {
        await cli.rebootAndReconnect();
        setRebootPending(false);
        push('received', t('meshcoreCompanionCli.rebooting'));
      } else {
        await cli.powerOff();
        push('received', t('meshcoreCompanionCli.poweringOff'));
      }
    } catch (e: unknown) {
      console.debug('[MeshCoreTerminal] confirm command failed ' + errLikeToLogString(e));
      push('error', translateMeshcoreUserMessage(t, errLikeToLogString(e)));
    } finally {
      setBusy(false);
      focusInput();
    }
  };

  const visibleEntries = entries.filter((entry) =>
    entry.text.toLowerCase().includes(search.trim().toLowerCase()),
  );

  return (
    <section
      data-panel-anchor="Terminal"
      aria-label={t('meshcoreCompanionCli.terminalHeading')}
      className="space-y-3"
    >
      <div>
        <h2 className="text-ink-100 text-base font-semibold">
          {t('meshcoreCompanionCli.terminalHeading')}
        </h2>
        <p className="text-muted max-w-3xl text-xs">
          {t('meshcoreCompanionCli.terminalDescription', {
            radio: selfName || t('meshcoreCompanionCli.terminalUnknownRadio'),
          })}
          {firmwareVersion ? ` · firmware ${firmwareVersion}` : ''}
        </p>
      </div>
      {disabled ? (
        <p className="text-muted text-sm" role="status">
          {t('meshcoreCompanionCli.requiresCliFirmware')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_COMMANDS.map((command) => (
              <button
                key={command}
                type="button"
                disabled={busy}
                onClick={() => {
                  void runCommand(command);
                }}
                className="border-ink-700 text-ink-200 hover:bg-ink-800 text-2xs rounded border px-2 py-1 font-mono disabled:opacity-50"
                aria-label={t('meshcoreCompanionCli.terminalQuickAria', { command })}
              >
                {command}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
              placeholder={t('meshcoreCompanionCli.terminalSearchPlaceholder')}
              aria-label={t('meshcoreCompanionCli.terminalSearchAria')}
              className={`${INPUT_CLASS} max-w-xs flex-1`}
            />
            <button
              type="button"
              disabled={entries.length === 0}
              onClick={exportTranscript}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.terminalExport')}
            </button>
            <button
              type="button"
              disabled={entries.length === 0}
              onClick={() => {
                setEntries([]);
              }}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.terminalClear')}
            </button>
          </div>
          <ol
            aria-label={t('meshcoreCompanionCli.consoleLog')}
            className="bg-deep-black border-ink-800 h-[min(52vh,32rem)] space-y-0.5 overflow-y-auto rounded-xl border p-3 font-mono text-xs"
          >
            {visibleEntries.length === 0 ? (
              <li className="text-muted">{t('meshcoreCompanionCli.terminalEmpty')}</li>
            ) : (
              visibleEntries.map((entry) => (
                <li
                  key={entry.id}
                  className={
                    entry.kind === 'sent'
                      ? 'text-ink-300'
                      : entry.kind === 'error'
                        ? 'text-red-400'
                        : 'text-ink-100'
                  }
                >
                  {entry.kind === 'sent' ? `> ${entry.text}` : entry.text}
                </li>
              ))
            )}
          </ol>
          {rebootPending && (
            <p className="text-xs text-orange-300" role="status">
              {t('meshcoreCompanionCli.rebootPending')}
            </p>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void runCommand();
            }}
          >
            <input
              ref={inputRef}
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={t('meshcoreCompanionCli.consoleInput')}
              placeholder={t('meshcoreCompanionCli.consolePlaceholder')}
              value={input}
              disabled={disabled}
              readOnly={busy}
              onChange={(e) => {
                setInput(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                if (history.length === 0) return;
                e.preventDefault();
                const nextIndex =
                  e.key === 'ArrowUp'
                    ? Math.min(history.length - 1, historyIndex + 1)
                    : Math.max(-1, historyIndex - 1);
                setHistoryIndex(nextIndex);
                setInput(nextIndex < 0 ? '' : history[history.length - 1 - nextIndex]);
              }}
              className="bg-secondary-dark border-ink-600 text-ink-200 rounded-control min-w-0 flex-1 border px-3 py-2 font-mono text-sm"
            />
            <button
              type="submit"
              disabled={disabled || busy || input.trim() === ''}
              className="bg-brand-green text-app-bg rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {busy ? t('meshcoreCompanionCli.applying') : t('meshcoreCompanionCli.consoleSend')}
            </button>
          </form>
        </>
      )}
      {pendingConfirm && (
        <ConfirmModal
          title={t(
            pendingConfirm === 'reboot'
              ? 'meshcoreCompanionCli.confirm.reboot.title'
              : 'meshcoreCompanionCli.confirm.poweroff.title',
          )}
          message={t(
            pendingConfirm === 'reboot'
              ? 'meshcoreCompanionCli.confirm.reboot.message'
              : 'meshcoreCompanionCli.confirm.poweroff.message',
          )}
          confirmLabel={t(
            pendingConfirm === 'reboot'
              ? 'meshcoreCompanionCli.confirm.reboot.confirm'
              : 'meshcoreCompanionCli.confirm.poweroff.confirm',
          )}
          danger={pendingConfirm === 'poweroff'}
          onConfirm={() => {
            void confirmPending();
          }}
          onCancel={() => {
            setPendingConfirm(null);
          }}
        />
      )}
    </section>
  );
}
