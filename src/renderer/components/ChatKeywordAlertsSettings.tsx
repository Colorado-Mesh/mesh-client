import { useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import {
  CHAT_KEYWORD_ALERTS_MAX,
  type ChatKeywordAlertRule,
  type ChatKeywordAlertScope,
  compileChatKeywordAlertRule,
  getChatKeywordAlertRules,
  isUnsafeChatKeywordRegex,
  saveChatKeywordAlertRules,
  subscribeChatKeywordAlertRules,
} from '../lib/chatKeywordAlerts';
import { errLikeToLogString } from '../lib/errLikeToLogString';

const SCOPE_LABEL_KEYS = {
  all: 'chatKeywordAlerts.scopeAll',
  meshtastic: 'globalMessageSearch.meshtastic',
  meshcore: 'globalMessageSearch.meshcore',
  reticulum: 'globalMessageSearch.reticulum',
  meshcom: 'globalMessageSearch.meshcom',
} as const;

import { buttonClassName } from './ui/Button';
import { INPUT_BOX_CLASS } from './ui/formClasses';

/** App → Notifications: cross-protocol keyword / regex alerts. */
export function ChatKeywordAlertsSettings() {
  const { t } = useTranslation();
  const rules = useSyncExternalStore(
    subscribeChatKeywordAlertRules,
    getChatKeywordAlertRules,
    getChatKeywordAlertRules,
  );
  const [draft, setDraft] = useState('');
  const [regex, setRegex] = useState(false);
  const [scope, setScope] = useState<ChatKeywordAlertScope>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const persist = useCallback(
    async (next: ChatKeywordAlertRule[]) => {
      setBusy(true);
      setError('');
      try {
        await saveChatKeywordAlertRules(next);
      } catch (e) {
        console.warn('mcL1671 [ChatKeywordAlerts] save failed ' + errLikeToLogString(e));
        setError(t('chatKeywordAlerts.saveFailed'));
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  const addRule = () => {
    const pattern = draft.trim();
    if (!pattern) return;
    if (regex && isUnsafeChatKeywordRegex(pattern)) {
      setError(t('chatKeywordAlerts.unsafeRegex'));
      return;
    }
    if (!compileChatKeywordAlertRule(pattern, regex)) {
      setError(t('chatKeywordAlerts.invalidRegex'));
      return;
    }
    setDraft('');
    setError('');
    void persist([
      ...rules,
      {
        id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        pattern,
        regex,
        caseSensitive: false,
        scope,
      },
    ]);
  };

  return (
    <div className="space-y-2">
      <p className="text-muted text-xs leading-relaxed">
        {t('chatKeywordAlerts.help', { max: CHAT_KEYWORD_ALERTS_MAX })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          autoComplete="off"
          spellCheck={false}
          disabled={busy || rules.length >= CHAT_KEYWORD_ALERTS_MAX}
          aria-label={t('chatKeywordAlerts.patternAria')}
          placeholder={t('chatKeywordAlerts.placeholder')}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            addRule();
          }}
          className={`${INPUT_BOX_CLASS} min-w-40 flex-1`}
        />
        <label className="text-ink-300 flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={regex}
            onChange={(e) => {
              setRegex(e.target.checked);
              setError('');
            }}
            className="accent-brand-green h-4 w-4 rounded"
          />
          {t('chatKeywordAlerts.regex')}
        </label>
        <select
          aria-label={t('chatKeywordAlerts.scope')}
          value={scope}
          onChange={(e) => {
            setScope(e.target.value as ChatKeywordAlertScope);
          }}
          className={`${INPUT_BOX_CLASS} text-xs`}
        >
          <option value="all">{t('chatKeywordAlerts.scopeAll')}</option>
          <option value="meshtastic">{t('globalMessageSearch.meshtastic')}</option>
          <option value="meshcore">{t('globalMessageSearch.meshcore')}</option>
          <option value="reticulum">{t('globalMessageSearch.reticulum')}</option>
          <option value="meshcom">{t('globalMessageSearch.meshcom')}</option>
        </select>
        <button
          type="button"
          disabled={busy || !draft.trim() || rules.length >= CHAT_KEYWORD_ALERTS_MAX}
          aria-label={t('chatKeywordAlerts.addAria')}
          className={buttonClassName('secondary', 'sm')}
          onClick={addRule}
        >
          {t('chatKeywordAlerts.add')}
        </button>
      </div>
      {rules.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('chatKeywordAlerts.listAria')}>
          {rules.map((rule) => (
            <li
              key={rule.id}
              className="border-ink-600 bg-ink-900/60 text-ink-100 rounded-control inline-flex items-center gap-1 border px-2 py-0.5 font-mono text-xs"
            >
              <span>
                {rule.regex ? `/${rule.pattern}/` : rule.pattern} ·{' '}
                {rule.scope === 'all'
                  ? t('chatKeywordAlerts.scopeAll')
                  : t(SCOPE_LABEL_KEYS[rule.scope])}
              </span>
              <button
                type="button"
                disabled={busy}
                aria-label={t('chatKeywordAlerts.removeAria', { pattern: rule.pattern })}
                className="text-muted hover:text-red-400"
                onClick={() => {
                  void persist(rules.filter((r) => r.id !== rule.id));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted text-xs">{t('chatKeywordAlerts.empty')}</p>
      )}
      {error ? (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}
