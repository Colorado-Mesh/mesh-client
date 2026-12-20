import { app } from 'electron';
import fs from 'fs';
import path from 'path';

/** Read persisted TAK server settings; returns null when no settings file exists. */
export function loadSavedTakSettingsRaw(): unknown {
  const settingsPath = path.join(app.getPath('userData'), 'tak-settings.json');
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  // Backfill autoStart for settings files saved before the field was added.
  if (
    raw != null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).autoStart !== 'boolean'
  ) {
    return { ...(raw as Record<string, unknown>), autoStart: false };
  }
  return raw;
}
