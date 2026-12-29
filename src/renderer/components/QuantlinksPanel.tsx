// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';

const Panel = lazy(() => import('./quantlinks/QuantlinksPanel'));

/** Protocol-independent quantlinks section. The sidecar starts only once it is opened. */
export function QuantlinksSection() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="rounded-card border-ink-800 border"
      data-testid="quantlinks-section"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="text-ink-100 cursor-pointer px-4 py-3 text-sm font-medium">
        {t('quantlinks.title')}
      </summary>
      <div className="space-y-3 px-4 pb-4">
        <p className="text-muted text-xs">{t('quantlinks.subtitle')}</p>
        {open && (
          <Suspense fallback={<p className="text-muted text-xs">{t('quantlinks.loading')}</p>}>
            <Panel />
          </Suspense>
        )}
      </div>
    </details>
  );
}
