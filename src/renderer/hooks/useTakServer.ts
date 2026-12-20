import { useEffect, useRef, useState } from 'react';

import type { TAKClientInfo, TAKServerStatus, TAKSettings } from '@/shared/tak-types';

const DEFAULT_SETTINGS: TAKSettings = {
  enabled: false,
  port: 8089,
  serverName: 'mesh-client',
  requireClientCert: true,
  autoStart: false,
};

export interface UseTakServerResult {
  status: TAKServerStatus;
  clients: TAKClientInfo[];
  settings: TAKSettings;
  /** True after the persisted settings read settled (saved values or defaults applied). */
  settingsLoaded: boolean;
  isLoading: boolean;
  error: string | null;
  takClientLoss: boolean;
  setSettings: (s: TAKSettings) => void;
  start: (s: TAKSettings) => Promise<void>;
  stop: () => Promise<void>;
  generateDataPackage: () => Promise<boolean>;
  regenerateCertificates: () => Promise<void>;
}

export function useTakServer(): UseTakServerResult {
  const [status, setStatus] = useState<TAKServerStatus>({
    running: false,
    port: DEFAULT_SETTINGS.port,
    clientCount: 0,
  });
  const [clients, setClients] = useState<TAKClientInfo[]>([]);
  const [settings, setSettings] = useState<TAKSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [takClientLoss, setTakClientLoss] = useState(false);
  const statusRef = useRef(status);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    void window.electronAPI.tak
      .getSettings()
      .then((saved) => {
        if (!cancelled && saved) setSettings(saved);
      })
      .catch((e: unknown) => {
        console.debug('[TakServer] getSettings error:', e instanceof Error ? e.message : e);
      })
      .finally(() => {
        if (!cancelled) setSettingsLoaded(true);
      });
    void window.electronAPI.tak
      .getStatus()
      .then(setStatus)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
    void window.electronAPI.tak
      .getConnectedClients()
      .then(setClients)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });

    const unsubStatus = window.electronAPI.tak.onStatus((s) => {
      setStatus(s);
      if (s.error) setError(s.error);
      else setError(null);
      if (!s.running) setTakClientLoss(false);
    });
    const unsubConnected = window.electronAPI.tak.onClientConnected((client) => {
      setClients((prev) => [...prev, client]);
      setTakClientLoss(false);
    });
    const unsubDisconnected = window.electronAPI.tak.onClientDisconnected((id) => {
      setClients((prev) => prev.filter((c) => c.id !== id));
      if (statusRef.current.running) setTakClientLoss(true);
    });
    const unsubUpdated = window.electronAPI.tak.onClientUpdated((client) => {
      setClients((prev) => prev.map((c) => (c.id === client.id ? client : c)));
    });

    return () => {
      cancelled = true;
      unsubStatus();
      unsubConnected();
      unsubDisconnected();
      unsubUpdated();
    };
  }, []);

  const start = async (s: TAKSettings) => {
    setIsLoading(true);
    setError(null);
    setTakClientLoss(false);
    try {
      await window.electronAPI.tak.start(s);
      setSettings(s);
    } catch (err) {
      console.debug('[TakServer] start error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const stop = async () => {
    setIsLoading(true);
    setError(null);
    setTakClientLoss(false);
    try {
      await window.electronAPI.tak.stop();
    } catch (err) {
      console.debug('[TakServer] stop error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const generateDataPackage = async (): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      await window.electronAPI.tak.generateDataPackage();
      return true;
    } catch (err) {
      console.debug(
        '[TakServer] generateDataPackage error:',
        err instanceof Error ? err.message : err,
      );
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const regenerateCertificates = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await window.electronAPI.tak.regenerateCertificates();
    } catch (err) {
      console.debug(
        '[TakServer] regenerateCertificates error:',
        err instanceof Error ? err.message : String(err),
      );
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  return {
    status,
    clients,
    settings,
    settingsLoaded,
    isLoading,
    error,
    takClientLoss,
    setSettings,
    start,
    stop,
    generateDataPackage,
    regenerateCertificates,
  };
}
