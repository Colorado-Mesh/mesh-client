import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type ReachCheckServerInputError,
  readReachCheckServerInput,
} from '../lib/reachCheck/reachCheckServerInput';
import { INPUT_CLASS } from './ui/formClasses';

export interface ReachCheckServerFieldProps {
  id: string;
  /** Saved origin, or `''`. */
  value: string;
  /** Called with a checked origin, or `''` when the field is cleared. Returns whether it was saved. */
  onCommit: (origin: string) => boolean;
}

type FieldError = ReachCheckServerInputError | 'save_failed';

/** The reach check server address input with its help text and inline error. */
export default function ReachCheckServerField({ id, value, onCommit }: ReachCheckServerFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  const [error, setError] = useState<FieldError | null>(null);
  // A new saved value from outside (another field, a reload) replaces the draft.
  if (value !== savedValue) {
    setSavedValue(value);
    setDraft(value);
    setError(null);
  }

  const commit = (): void => {
    const result = readReachCheckServerInput(draft);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDraft(result.origin);
    // A refused save keeps the typed address in the field, so the next blur or Enter retries it.
    setError(result.origin === value || onCommit(result.origin) ? null : 'save_failed');
  };

  const errorMessage = (fieldError: FieldError): string => {
    if (fieldError === 'not_public') return t('reachCheck.serverNotPublic');
    if (fieldError === 'save_failed') return t('reachCheck.serverSaveFailed');
    return t('reachCheck.serverInvalid');
  };

  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-ink-300 text-sm">
        {t('reachCheck.serverLabel')}
      </label>
      <input
        id={id}
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={draft}
        placeholder={t('reachCheck.serverPlaceholder')}
        aria-invalid={error && error !== 'save_failed' ? true : undefined}
        aria-describedby={error ? `${helpId} ${errorId}` : helpId}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          // The Enter that commits input-method text belongs to the composition.
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            commit();
          }
        }}
        className={INPUT_CLASS}
      />
      <p id={helpId} className="text-muted text-xs">
        {t('reachCheck.serverHelp')}
      </p>
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-red-400">
          {errorMessage(error)}
        </p>
      ) : null}
    </div>
  );
}
