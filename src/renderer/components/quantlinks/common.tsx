// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { logCaughtDebug } from '@/renderer/lib/caughtErrorPolicy';
import { quantlinksCode, quantlinksErrorText, shortId } from '@/renderer/lib/quantlinksClient';
import type { QuantlinksDirectory, QuantlinksProtectionMode } from '@/shared/quantlinks-types';

import { Button, type ButtonVariant } from '../ui/Button';
import { FIELD_LABEL_CLASS, INPUT_BOX_SM_CLASS, NOTICE_CLASS } from '../ui/formClasses';

export const MUTED = 'text-muted text-xs';
export const ROW = 'flex flex-wrap items-end gap-2';
export const ITEM = 'rounded-control border-ink-800 space-y-1.5 border p-2.5 text-xs';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-card border-ink-800 bg-deep-black space-y-3 p-3">
      <h4 className="text-ink-100 text-sm font-medium">{title}</h4>
      {children}
    </section>
  );
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: keyof typeof NOTICE_CLASS;
  children: ReactNode;
}) {
  return (
    <p role={tone === 'error' ? 'alert' : 'status'} className={NOTICE_CLASS[tone]}>
      {children}
    </p>
  );
}

export function Action({
  label,
  onClick,
  disabled,
  variant = 'secondary',
  context,
  pressed,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: ButtonVariant;
  /** Names the row this button acts on for screen readers. */
  context?: string;
  pressed?: boolean;
}) {
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={disabled}
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={context ? `${label}: ${context}` : label}
    >
      {label}
    </Button>
  );
}

export function Field({
  label,
  value,
  onChange,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'number';
}) {
  return (
    <label className="flex min-w-40 flex-1 flex-col gap-1">
      <span className={FIELD_LABEL_CLASS}>{label}</span>
      <input
        type={type}
        aria-label={label}
        className={INPUT_BOX_SM_CLASS}
        maxLength={256}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

export function ErrorNotice({ code }: { code: string | null }) {
  const { t } = useTranslation();
  return code ? <Notice tone="error">{quantlinksErrorText(t, code)}</Notice> : null;
}

export function Protection({ mode }: { mode: QuantlinksProtectionMode }) {
  const { t } = useTranslation();
  return mode === 'personal-endpoint' ? (
    <span className="text-xs text-green-400">{t('quantlinks.protection.personal')}</span>
  ) : (
    <span className="text-xs text-orange-300">{t('quantlinks.protection.service')}</span>
  );
}

export function DirectorySummary({ directory }: { directory: QuantlinksDirectory }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      <p title={directory.identity}>
        {t('quantlinks.directory.identity', { id: shortId(directory.identity) })}
      </p>
      <p className={MUTED}>{t('quantlinks.directory.version', { version: directory.version })}</p>
      {directory.node && (
        <p className={MUTED} title={directory.node}>
          {t('quantlinks.directory.host', { node: shortId(directory.node) })}
        </p>
      )}
      {directory.devices.length > 0 ? (
        <p>{t('quantlinks.directory.devices', { devices: directory.devices.join(', ') })}</p>
      ) : (
        <Notice tone="warn">{t('quantlinks.directory.noDevices')}</Notice>
      )}
      {directory.nodeDevices.length > 0 && (
        <Notice tone="warn">
          {t('quantlinks.directory.nodeDevices', { devices: directory.nodeDevices.join(', ') })}
        </Notice>
      )}
      {directory.stale && <Notice tone="warn">{t('quantlinks.directory.stale')}</Notice>}
    </div>
  );
}

export type OnRefused = (code: string) => void;

/** Runs one user action at a time and keeps its failure for display. */
export function useAction(onRefused?: OnRefused) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    action()
      .catch((err: unknown) => {
        logCaughtDebug('quantlinks', err);
        const code = quantlinksCode(err);
        if (code === 'dismissed') return;
        setError(code);
        onRefused?.(code);
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return { busy, error, run };
}
