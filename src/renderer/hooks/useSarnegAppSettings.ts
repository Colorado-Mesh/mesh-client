import { useEffect, useState } from 'react';

import {
  isSarnegComposeEnabled,
  isSarnegIncidentAutoDecode,
} from '@/renderer/lib/appSettingsStorage';

function useAppSettingFlag(read: () => boolean): boolean {
  const [enabled, setEnabled] = useState(read);

  useEffect(() => {
    const sync = () => {
      setEnabled((prev) => {
        const next = read();
        return prev === next ? prev : next;
      });
    };
    window.addEventListener('mesh-client:appSettings', sync);
    // Subscribe first, then sync: a save that landed between render and this effect is picked up
    // here instead of waiting for the next settings event.
    sync();
    return () => {
      window.removeEventListener('mesh-client:appSettings', sync);
    };
  }, [read]);

  return enabled;
}

/** Show the SARNEG encode mode toggle in chat composers (App → SARNEG; default off). */
export function useSarnegComposeEnabled(): boolean {
  return useAppSettingFlag(isSarnegComposeEnabled);
}

/** Incident Command auto-decode of received SARNEG (App → SARNEG; default off). */
export function useSarnegIncidentAutoDecode(): boolean {
  return useAppSettingFlag(isSarnegIncidentAutoDecode);
}
