import { Plus, X } from 'lucide-react-motion';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, IconButton } from '@/renderer/components/ui/Button';
import { INPUT_BOX_SM_CLASS } from '@/renderer/components/ui/formClasses';
import { normalizeRrcHubHash } from '@/renderer/lib/rrc/rrcHubHash';

export interface RrcHubHashListEditorProps {
  label: string;
  description?: string;
  values: string[];
  onChange: (values: string[]) => void;
  anchorId?: string;
  inputId: string;
  disabled?: boolean;
}

/** Editable list of 32-hex identity hashes (operators, bans, voiced, invites). */
export function RrcHubHashListEditor({
  label,
  description,
  values,
  onChange,
  anchorId,
  inputId,
  disabled = false,
}: RrcHubHashListEditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    const normalized = normalizeRrcHubHash(draft);
    if (!normalized) {
      setError(t('rrcHub.errors.invalidIdentityHash'));
      return;
    }
    if (values.includes(normalized)) {
      setDraft('');
      setError(null);
      return;
    }
    onChange([...values, normalized]);
    setDraft('');
    setError(null);
  };

  return (
    <div data-setting-anchor={anchorId} className="space-y-1.5">
      <label htmlFor={inputId} className="text-muted text-xs">
        {label}
      </label>
      {description ? <p className="text-muted text-xs">{description}</p> : null}
      <div className="flex flex-wrap gap-2">
        <input
          id={inputId}
          type="text"
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          placeholder={t('rrcHub.identityHashPlaceholder')}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
        />
        <Button
          size="sm"
          variant="secondary"
          icon={<Plus aria-hidden size={14} />}
          disabled={disabled}
          onClick={add}
          aria-label={t('rrcHub.addHashAria', { label })}
        >
          {t('rrcHub.add')}
        </Button>
      </div>
      {error ? <p className="text-xs text-red-400">{error}</p> : null}
      {values.length > 0 ? (
        <ul className="space-y-1">
          {values.map((hash) => (
            <li
              key={hash}
              className="bg-app-bg border-ink-800 flex items-center gap-2 rounded border px-2 py-1"
            >
              <code className="text-ink-300 min-w-0 flex-1 truncate font-mono text-xs">{hash}</code>
              <IconButton
                variant="danger"
                size="sm"
                icon={<X aria-hidden size={14} />}
                disabled={disabled}
                aria-label={t('rrcHub.removeHashAria', { hash })}
                onClick={() => {
                  onChange(values.filter((v) => v !== hash));
                }}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted text-xs">{t('rrcHub.none')}</p>
      )}
    </div>
  );
}
