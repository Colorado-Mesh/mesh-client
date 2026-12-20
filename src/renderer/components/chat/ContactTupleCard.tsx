import { UserPlus } from 'lucide-react-motion';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshcoreContactTuple } from '@/shared/meshcoreContactTuple';

import { asAppTranslationKey } from '../../lib/i18nKeys';

const TYPE_LABEL_KEYS: Record<MeshcoreContactTuple['type'], string> = {
  1: 'chatPayload.contactCard.typeCompanion',
  2: 'chatPayload.contactCard.typeRepeater',
  3: 'chatPayload.contactCard.typeRoom',
  4: 'chatPayload.contactCard.typeSensor',
};

function shortKey(key: string): string {
  return `${key.slice(0, 6)}…${key.slice(-6)}`;
}

export interface ContactTupleCardProps {
  tuple: MeshcoreContactTuple;
  onAdd: (tuple: MeshcoreContactTuple) => Promise<boolean> | boolean;
}

/** Non-interactive display of a shared MeshCore contact with an Add action. */
export function ContactTupleCard({ tuple, onAdd }: ContactTupleCardProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');

  const canAdd = state === 'idle' || state === 'failed';

  const add = async () => {
    if (!canAdd) return;
    setState('busy');
    try {
      setState((await onAdd(tuple)) ? 'done' : 'failed');
    } catch (e: unknown) {
      console.debug('[renderer/components/chat/ContactTupleCard] add failed:', e);
      setState('failed');
    }
  };

  return (
    <div
      className="border-ink-700 bg-ink-900/60 flex items-center gap-2 rounded-lg border p-2"
      data-testid="chat-contact-card"
    >
      <span
        aria-hidden
        className="bg-ink-800 text-ink-200 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
      >
        {tuple.name.slice(0, 2).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-ink-100 truncate text-xs font-semibold">{tuple.name}</div>
        <div className="text-ink-400 text-2xs truncate">
          {t(asAppTranslationKey(TYPE_LABEL_KEYS[tuple.type]))} · {shortKey(tuple.publicKeyHex)}
        </div>
      </div>
      <button
        type="button"
        className="border-ink-600 bg-ink-800 text-ink-100 hover:border-ink-500 text-2xs flex shrink-0 items-center gap-1 rounded border px-2 py-1 disabled:opacity-60"
        aria-label={t('chatPayload.contactCard.addAria', { name: tuple.name })}
        disabled={!canAdd}
        onClick={() => {
          void add();
        }}
      >
        <UserPlus aria-hidden className="h-3 w-3" />
        {state === 'done'
          ? t('chatPayload.contactCard.added')
          : state === 'failed'
            ? t('chatPayload.contactCard.failed')
            : t('chatPayload.contactCard.add')}
      </button>
    </div>
  );
}
