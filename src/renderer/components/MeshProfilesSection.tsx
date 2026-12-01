import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';

import { useMeshProfiles } from '../hooks/useMeshProfiles';
import { errLikeToLogString } from '../lib/errLikeToLogString';
import { useToast } from './Toast';

export function MeshProfilesSection() {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const {
    profiles,
    activeProfileId,
    loaded,
    createProfile,
    renameProfile,
    archiveProfile,
    switchProfile,
  } = useMeshProfiles();
  const [newName, setNewName] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [renameDraft, setRenameDraft] = useState<Record<string, string>>({});

  const handleCreate = useCallback(async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      await createProfile(name, newNotes.trim() || undefined);
      setNewName('');
      setNewNotes('');
      addToast(t('meshProfiles.created', { name }), 'success');
    } catch (err) {
      console.warn('mcL1527 [MeshProfilesSection] create failed ' + errLikeToLogString(err));
      addToast(
        t('meshProfiles.createFailed', {
          message: err instanceof Error ? err.message : t('appPanel.unknownError'),
        }),
        'error',
      );
    }
  }, [addToast, createProfile, newName, newNotes, t]);

  const handleRename = useCallback(
    async (id: MeshProfileId) => {
      const name = renameDraft[id]?.trim();
      if (!name) return;
      try {
        await renameProfile(id, name);
        addToast(t('meshProfiles.renamed'), 'success');
      } catch (err) {
        console.warn('mcL1528 [MeshProfilesSection] rename failed ' + errLikeToLogString(err));
        addToast(
          t('meshProfiles.renameFailed', {
            message: err instanceof Error ? err.message : t('appPanel.unknownError'),
          }),
          'error',
        );
      }
    },
    [addToast, renameDraft, renameProfile, t],
  );

  const handleArchive = useCallback(
    async (id: MeshProfileId, name: string) => {
      try {
        await archiveProfile(id);
        addToast(t('meshProfiles.archived', { name }), 'success');
      } catch (err) {
        console.warn('mcL1529 [MeshProfilesSection] archive failed ' + errLikeToLogString(err));
        addToast(
          t('meshProfiles.archiveFailed', {
            message: err instanceof Error ? err.message : t('appPanel.unknownError'),
          }),
          'error',
        );
      }
    },
    [addToast, archiveProfile, t],
  );

  const handleSwitch = useCallback(
    async (id: MeshProfileId) => {
      try {
        await switchProfile(id);
      } catch (err) {
        console.warn('mcL1559 [MeshProfilesSection] switch failed ' + errLikeToLogString(err));
        addToast(
          t('appPanel.actionFailed', {
            message: err instanceof Error ? err.message : t('appPanel.unknownError'),
          }),
          'error',
        );
      }
    },
    [addToast, switchProfile, t],
  );

  if (!loaded) return null;

  return (
    <div data-setting-anchor="app.meshProfiles" className="space-y-4">
      <p className="text-muted text-sm">{t('meshProfiles.description')}</p>
      <ul className="space-y-3">
        {profiles.map((p) => {
          const isActive = p.id === activeProfileId;
          const renameValue = renameDraft[p.id] ?? p.name;
          return (
            <li
              key={p.id}
              className="border-ink-800 bg-ink-900/40 rounded-card flex flex-col gap-2 border p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  aria-label={t('meshProfiles.renameAria', { name: p.name })}
                  className="bg-ink-900 border-ink-700 text-ink-100 focus:border-brand-green rounded-control min-w-[10rem] flex-1 border px-2 py-1 text-sm"
                  value={renameValue}
                  onChange={(e) => {
                    setRenameDraft((prev) => ({ ...prev, [p.id]: e.target.value }));
                  }}
                />
                <button
                  type="button"
                  className="bg-ink-800 text-ink-200 hover:bg-ink-700 rounded-control px-3 py-1 text-sm"
                  onClick={() => void handleRename(p.id)}
                >
                  {t('meshProfiles.renameButton')}
                </button>
                <button
                  type="button"
                  className="bg-brand-green text-app-bg rounded-control px-3 py-1 text-sm font-medium disabled:opacity-50"
                  disabled={isActive}
                  onClick={() => void handleSwitch(p.id)}
                >
                  {isActive ? t('meshProfiles.activeBadge') : t('meshProfiles.switchButton')}
                </button>
                <button
                  type="button"
                  className="rounded-control px-2 py-1 text-sm text-red-400 hover:text-red-300"
                  disabled={profiles.length <= 1}
                  aria-label={t('meshProfiles.archiveAria', { name: p.name })}
                  onClick={() => void handleArchive(p.id, p.name)}
                >
                  {t('meshProfiles.archiveButton')}
                </button>
              </div>
              {p.notes ? <p className="text-muted text-xs">{p.notes}</p> : null}
            </li>
          );
        })}
      </ul>
      <div className="space-y-2">
        <h3 className="text-ink-200 text-sm font-medium">{t('meshProfiles.createHeading')}</h3>
        <input
          type="text"
          aria-label={t('meshProfiles.createNameAria')}
          placeholder={t('meshProfiles.createNamePlaceholder')}
          className="bg-ink-900 border-ink-700 text-ink-100 focus:border-brand-green rounded-control w-full border px-2 py-1.5 text-sm"
          value={newName}
          onChange={(e) => {
            setNewName(e.target.value);
          }}
        />
        <textarea
          aria-label={t('meshProfiles.createNotesAria')}
          placeholder={t('meshProfiles.createNotesPlaceholder')}
          className="bg-ink-900 border-ink-700 text-ink-100 focus:border-brand-green rounded-control w-full border px-2 py-1.5 text-sm"
          rows={2}
          value={newNotes}
          onChange={(e) => {
            setNewNotes(e.target.value);
          }}
        />
        <button
          type="button"
          className="bg-brand-green text-app-bg rounded-control px-4 py-2 text-sm font-medium disabled:opacity-50"
          disabled={!newName.trim()}
          onClick={() => void handleCreate()}
        >
          {t('meshProfiles.createButton')}
        </button>
      </div>
    </div>
  );
}
