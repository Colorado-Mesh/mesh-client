import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  loadOrCreateWadameshWebSettingsId,
  resolveWadameshConsoleUrl,
  saveWadameshConsoleUrl,
} from '@/renderer/lib/wadameshConsole';
import {
  WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH,
  type WadameshWebSettingsCategory,
  type WadameshWebSettingsCats,
  type WadameshWebSettingsChange,
  type WadameshWebSettingsItem,
  type WadameshWebSettingsViewInfo,
} from '@/shared/wadameshWebSettings';

import { ConfirmModal } from './ConfirmModal';
import { INPUT_CLASS } from './ui/formClasses';
import { Switch } from './ui/Switch';

type AuthView = 'idle' | 'connecting' | 'waiting' | 'denied' | 'error' | 'ready';

interface CategoryLocation {
  path: string;
  title: string;
}

interface PendingConfirm {
  message: string;
  applied: boolean;
  danger: boolean;
  request: RunPayload;
  items: WadameshWebSettingsItem[];
}

interface RunPayload {
  index: number;
  confirm: boolean;
  changes: WadameshWebSettingsChange[];
}

export interface WadameshWebSettingsProps {
  consoleUrl?: string | null;
  /** Connected radio's stable key (public key hex); keys the saved console address. */
  radioKey?: string | null;
  disabled: boolean;
  onToast?: (message: string, kind: 'success' | 'error') => void;
}

function isNumericCategory(
  category: WadameshWebSettingsCategory,
): category is WadameshWebSettingsCategory & { id: number } {
  return typeof category.id === 'number' && Number.isInteger(category.id);
}

function maxBorderIndex(borderWidths: number[] | undefined): number {
  if (!borderWidths || borderWidths.length === 0) return 0;
  let best = 0;
  for (let i = 1; i < borderWidths.length; i += 1) {
    if ((borderWidths[i] ?? 0) > (borderWidths[best] ?? 0)) best = i;
  }
  return best;
}

function choiceOptions(item: WadameshWebSettingsItem): string[] {
  if (Array.isArray(item.o)) return item.o.map(String);
  if (typeof item.o === 'string') return item.o.split('\n');
  return [];
}

function swatchColors(item: WadameshWebSettingsItem): string[] {
  if (Array.isArray(item.c)) return item.c;
  if (typeof item.c === 'string' && item.c) return [item.c];
  return [];
}

function defaultItemValue(item: WadameshWebSettingsItem): string {
  switch (item.k) {
    case 'switch':
      return Number(item.v) === 1 ? '1' : '0';
    case 'choice':
    case 'swatch':
      return String(maxBorderIndex(item.bw));
    case 'drop':
      return String(
        item.v !== '' && item.v != null && Number.isFinite(Number(item.v)) ? Number(item.v) : 0,
      );
    case 'slider':
      return String(
        item.v !== '' && item.v != null && Number.isFinite(Number(item.v))
          ? Number(item.v)
          : (item.mn ?? 0),
      );
    case 'field':
      return item.pw ? '' : String(item.v ?? '');
    case 'step':
      return '0';
    case 'tile':
    case 'dot':
      return item.on ? '1' : '0';
    default:
      return '';
  }
}

function tileGroupKey(item: WadameshWebSettingsItem): string {
  return `${item.k}:${item.g ?? item.i}`;
}

function defaultSelectedTileId(group: WadameshWebSettingsItem[]): number | null {
  const on = group.find((item) => item.on === 1);
  if (on) return on.i;
  const borderWeight = (item: WadameshWebSettingsItem) => {
    let max = 0;
    for (const width of item.bw ?? []) max = Math.max(max, width);
    return max;
  };
  const best = group.reduce<WadameshWebSettingsItem | null>((current, item) => {
    if (!current) return item;
    return borderWeight(item) > borderWeight(current) ? item : current;
  }, null);
  return best?.i ?? group[0]?.i ?? null;
}

function editsToChanges(edits: Record<number, string>): WadameshWebSettingsChange[] {
  return Object.entries(edits).map(([index, value]) => ({ index: Number(index), value }));
}

function filterStepChanges(
  changes: WadameshWebSettingsChange[],
  items: WadameshWebSettingsItem[],
): WadameshWebSettingsChange[] {
  const kinds = new Map(items.map((item) => [item.i, item.k]));
  return changes.filter((change) => kinds.get(change.index) !== 'step');
}

function filterStepEdits(
  edits: Record<number, string>,
  items: WadameshWebSettingsItem[],
): Record<number, string> {
  const kinds = new Map(items.map((item) => [item.i, item.k]));
  return Object.fromEntries(
    Object.entries(edits).filter(([index]) => kinds.get(Number(index)) !== 'step'),
  );
}

/** WADAMESH-native settings from its web console Settings protocol (`/term` `@cfg`). */
export function WadameshWebSettings({
  consoleUrl,
  radioKey,
  disabled,
  onToast,
}: WadameshWebSettingsProps) {
  const { t } = useTranslation();
  const initialUrl = useMemo(
    () => consoleUrl?.trim() || resolveWadameshConsoleUrl(radioKey) || '',
    [consoleUrl, radioKey],
  );
  const clientId = useMemo(() => loadOrCreateWadameshWebSettingsId(), []);
  const startedUrlRef = useRef('');
  const loadedCatsUrlRef = useRef('');
  const sessionSeqRef = useRef(0);
  const requestSeqRef = useRef(0);
  const [address, setAddress] = useState(initialUrl);
  const [activeUrl, setActiveUrl] = useState(initialUrl);
  const activeUrlRef = useRef(initialUrl);
  const [authView, setAuthView] = useState<AuthView>('idle');
  const [authError, setAuthError] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [errorText, setErrorText] = useState('');
  const [cats, setCats] = useState<WadameshWebSettingsCats | null>(null);
  const [catId, setCatId] = useState<number | null>(null);
  const [history, setHistory] = useState<CategoryLocation[]>([]);
  const [view, setView] = useState<WadameshWebSettingsViewInfo | null>(null);
  const [items, setItems] = useState<WadameshWebSettingsItem[]>([]);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [pendingParent, setPendingParent] = useState<{
    path: string;
    nextHistory: CategoryLocation[];
  } | null>(null);

  useEffect(() => {
    activeUrlRef.current = activeUrl;
  }, [activeUrl]);

  useEffect(() => {
    return () => {
      sessionSeqRef.current += 1;
      requestSeqRef.current += 1;
      const urlToClose = activeUrlRef.current.trim();
      if (urlToClose && clientId) {
        void Promise.resolve(
          window.electronAPI.db.wadameshWebSettingsRequest(urlToClose, clientId, { op: 'close' }),
        ).catch((e: unknown) => {
          console.debug('[WadameshWebSettings] unmount close failed ' + errLikeToLogString(e));
        });
      }
    };
  }, [clientId]);

  const request = useCallback(
    async (
      url: string,
      opRequest: Parameters<typeof window.electronAPI.db.wadameshWebSettingsRequest>[2],
    ) => {
      if (!clientId) {
        return {
          ok: false as const,
          error: t('meshcoreCompanionCli.wadamesh.secureIdUnavailable'),
        };
      }
      return window.electronAPI.db.wadameshWebSettingsRequest(url, clientId, opRequest);
    },
    [clientId, t],
  );

  const handleRequestFailure = useCallback(
    (res: { error: string; sessionLost?: boolean; stalePage?: boolean }): void => {
      if (res.sessionLost) {
        setAuthView('error');
        setAuthError(res.error);
        setPendingParent(null);
        setPendingConfirm(null);
        setEdits({});
        return;
      }
      setErrorText(res.error);
      if (res.stalePage) setEdits({});
    },
    [],
  );

  const fetchViewInto = useCallback(
    async (
      url: string,
      categoryId: number,
      path: string,
      reqSeq: number,
      sessSeq: number,
    ): Promise<boolean> => {
      try {
        const res = await request(url, { op: 'view', catId: categoryId, path });
        if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return false;
        if (!res.ok) {
          handleRequestFailure(res);
          return false;
        }
        if (res.kind !== 'view') {
          setErrorText(t('meshcoreCompanionCli.wadamesh.loadFailed'));
          return false;
        }
        setView(res.data.view);
        setItems(res.data.items);
        setEdits({});
        return true;
      } catch (e: unknown) {
        if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return false;
        console.debug('[WadameshWebSettings] view failed ' + errLikeToLogString(e));
        setErrorText(t('meshcoreCompanionCli.wadamesh.loadFailed'));
        return false;
      }
    },
    [handleRequestFailure, request, t],
  );

  const loadView = useCallback(
    async (categoryId: number, path: string): Promise<boolean> => {
      const sessSeq = sessionSeqRef.current;
      const reqSeq = ++requestSeqRef.current;
      setBusy(true);
      setBusyLabel(t('meshcoreCompanionCli.wadamesh.loading'));
      setErrorText('');
      try {
        return await fetchViewInto(activeUrl, categoryId, path, reqSeq, sessSeq);
      } finally {
        if (requestSeqRef.current === reqSeq && sessionSeqRef.current === sessSeq) {
          setBusy(false);
          setBusyLabel('');
        }
      }
    },
    [activeUrl, fetchViewInto, t],
  );

  const loadCategories = useCallback(
    async (url: string): Promise<void> => {
      const sessSeq = sessionSeqRef.current;
      const reqSeq = ++requestSeqRef.current;
      setBusy(true);
      setBusyLabel(t('meshcoreCompanionCli.wadamesh.loading'));
      setErrorText('');
      setPendingParent(null);
      setPendingConfirm(null);
      try {
        const res = await request(url, { op: 'cats' });
        if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return;
        if (!res.ok) {
          handleRequestFailure(res);
          return;
        }
        if (res.kind !== 'cats') {
          setErrorText(t('meshcoreCompanionCli.wadamesh.loadFailed'));
          return;
        }
        setCats(res.data);
        const categories = res.data.g.flatMap((group) => group.c).filter(isNumericCategory);
        if (categories.length === 0) {
          setCatId(null);
          setHistory([]);
          setView(null);
          setItems([]);
          return;
        }
        const first = categories[0];
        setCatId(first.id);
        setHistory([{ path: '-', title: first.l }]);
        setEdits({});
        setView(null);
        setItems([]);
        await fetchViewInto(url, first.id, '-', reqSeq, sessSeq);
      } catch (e: unknown) {
        if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return;
        console.debug('[WadameshWebSettings] cats failed ' + errLikeToLogString(e));
        setErrorText(t('meshcoreCompanionCli.wadamesh.loadFailed'));
      } finally {
        if (requestSeqRef.current === reqSeq && sessionSeqRef.current === sessSeq) {
          setBusy(false);
          setBusyLabel('');
        }
      }
    },
    [fetchViewInto, handleRequestFailure, request, t],
  );

  const authenticate = useCallback(
    async (rawUrl: string): Promise<void> => {
      const sessSeq = ++sessionSeqRef.current;
      requestSeqRef.current += 1;
      const trimmed = rawUrl.trim();
      if (!trimmed) {
        setAuthView('error');
        setAuthError(t('meshcoreCompanionCli.wadamesh.addressRequired'));
        return;
      }
      if (!clientId) {
        setAuthView('error');
        setAuthError(t('meshcoreCompanionCli.wadamesh.secureIdUnavailable'));
        return;
      }
      setAuthView('connecting');
      setAuthError('');
      setErrorText('');
      setCats(null);
      setCatId(null);
      setHistory([]);
      setView(null);
      setItems([]);
      setEdits({});
      setPendingConfirm(null);
      setPendingParent(null);
      loadedCatsUrlRef.current = '';
      try {
        const res = await window.electronAPI.db.wadameshWebSettingsConnect(trimmed, clientId);
        if (sessionSeqRef.current !== sessSeq) return;
        const resolvedUrl = res.url ?? trimmed;
        setActiveUrl(resolvedUrl);
        setAddress(resolvedUrl);
        if (res.ok) {
          saveWadameshConsoleUrl(radioKey, resolvedUrl);
          setAuthView('ready');
          return;
        }
        if (res.status === 'waiting') {
          saveWadameshConsoleUrl(radioKey, resolvedUrl);
          setAuthView('waiting');
          setAuthError(res.error ?? '');
          return;
        }
        if (res.status === 'denied') {
          setAuthView('denied');
          setAuthError(res.error && !/denied/i.test(res.error) ? res.error : '');
          return;
        }
        setAuthView('error');
        setAuthError(res.error ?? t('meshcoreCompanionCli.wadamesh.connectFailed'));
      } catch (e: unknown) {
        if (sessionSeqRef.current !== sessSeq) return;
        console.debug('[WadameshWebSettings] connect failed ' + errLikeToLogString(e));
        setAuthView('error');
        setAuthError(t('meshcoreCompanionCli.wadamesh.connectFailed'));
      }
    },
    [clientId, radioKey, t],
  );

  const retryConnect = useCallback(async (): Promise<void> => {
    if (busy) return;
    const target = (address.trim() || activeUrl).trim();
    if (!target) {
      await authenticate(address);
      return;
    }
    const previous = activeUrl.trim();
    if (previous) {
      try {
        await request(previous, { op: 'close' });
      } catch (e: unknown) {
        console.debug('[WadameshWebSettings] close before retry failed ' + errLikeToLogString(e));
      }
    }
    startedUrlRef.current = target;
    await authenticate(target);
  }, [activeUrl, address, authenticate, busy, request]);

  const submitCode = useCallback(async (): Promise<void> => {
    if (busy) return;
    const target = (activeUrl || address).trim();
    if (!target) return;
    if (!clientId) {
      setAuthError(t('meshcoreCompanionCli.wadamesh.secureIdUnavailable'));
      return;
    }
    const sessSeq = sessionSeqRef.current;
    setBusy(true);
    setAuthError('');
    try {
      const res = await window.electronAPI.db.wadameshWebSettingsCode(
        target,
        clientId,
        code.trim(),
      );
      if (sessionSeqRef.current !== sessSeq) return;
      if (res.ok) {
        const resolvedUrl = res.url ?? target;
        setActiveUrl(resolvedUrl);
        setAddress(resolvedUrl);
        setCode('');
        saveWadameshConsoleUrl(radioKey, resolvedUrl);
        setAuthView('ready');
        return;
      }
      if (res.status === 'denied') setAuthView('denied');
      setAuthError(res.error ?? t('meshcoreCompanionCli.wadamesh.codeFailed'));
    } catch (e: unknown) {
      if (sessionSeqRef.current !== sessSeq) return;
      console.debug('[WadameshWebSettings] code failed ' + errLikeToLogString(e));
      setAuthError(t('meshcoreCompanionCli.wadamesh.codeFailed'));
    } finally {
      if (sessionSeqRef.current === sessSeq) setBusy(false);
    }
  }, [activeUrl, address, busy, clientId, code, radioKey, t]);

  useEffect(() => {
    if (!initialUrl) {
      const previous = activeUrlRef.current.trim();
      if (previous && clientId) {
        void Promise.resolve(
          window.electronAPI.db.wadameshWebSettingsRequest(previous, clientId, { op: 'close' }),
        ).catch((e: unknown) => {
          console.debug('[WadameshWebSettings] radio reset close failed ' + errLikeToLogString(e));
        });
      }
      sessionSeqRef.current += 1;
      requestSeqRef.current += 1;
      startedUrlRef.current = '';
      loadedCatsUrlRef.current = '';
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setAddress('');
        setActiveUrl('');
        setAuthView('idle');
        setAuthError('');
        setErrorText('');
        setCode('');
        setCats(null);
        setCatId(null);
        setHistory([]);
        setView(null);
        setItems([]);
        setEdits({});
        setPendingConfirm(null);
        setPendingParent(null);
        setBusy(false);
        setBusyLabel('');
      });
      return () => {
        cancelled = true;
      };
    }
    if (startedUrlRef.current === initialUrl) return;
    startedUrlRef.current = initialUrl;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setAddress(initialUrl);
      setActiveUrl(initialUrl);
      if (!clientId) {
        setAuthView('error');
        setAuthError(t('meshcoreCompanionCli.wadamesh.secureIdUnavailable'));
        return;
      }
      void authenticate(initialUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [authenticate, clientId, initialUrl, radioKey, t]);

  useEffect(() => {
    if (authView !== 'waiting' || !activeUrl || !clientId) return;
    let cancelled = false;
    let timer: number | null = null;
    const sessSeq = sessionSeqRef.current;
    const schedule = (): void => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void tick();
      }, 1000);
    };
    const tick = async (): Promise<void> => {
      try {
        const res = await window.electronAPI.db.wadameshWebSettingsConnect(activeUrl, clientId);
        if (cancelled || sessionSeqRef.current !== sessSeq) return;
        if (res.ok) {
          setAuthView('ready');
          setAuthError('');
          return;
        }
        if (res.status === 'denied' || res.status === 'error') {
          setAuthView(res.status);
          setAuthError(
            res.status === 'denied' && res.error && /denied/i.test(res.error)
              ? ''
              : (res.error ?? ''),
          );
          return;
        }
      } catch (e: unknown) {
        console.debug('[WadameshWebSettings] approval poll failed ' + errLikeToLogString(e));
      }
      schedule();
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [activeUrl, authView, clientId]);

  useEffect(() => {
    if (authView !== 'ready' || !activeUrl) return;
    if (loadedCatsUrlRef.current === activeUrl) return;
    loadedCatsUrlRef.current = activeUrl;
    void loadCategories(activeUrl);
  }, [activeUrl, authView, loadCategories]);

  const categories = useMemo(
    () => cats?.g.flatMap((group) => group.c).filter(isNumericCategory) ?? [],
    [cats],
  );
  const categoryGroups = useMemo(
    () =>
      cats?.g
        .map((group) => ({ ...group, c: group.c.filter(isNumericCategory) }))
        .filter((group) => group.c.length > 0) ?? [],
    [cats],
  );

  const selectCategory = (nextId: number): void => {
    const category = categories.find((entry) => entry.id === nextId);
    setPendingParent(null);
    setCatId(nextId);
    setHistory([{ path: '-', title: category?.l ?? '' }]);
    setEdits({});
    setView(null);
    setItems([]);
    void loadView(nextId, '-');
  };

  const goBack = (): void => {
    if (busy || disabled || history.length <= 1 || catId == null) return;
    const nextHistory = history.slice(0, -1);
    const target = nextHistory[nextHistory.length - 1];
    void (async () => {
      const ok = await loadView(catId, target.path);
      if (ok) setHistory(nextHistory);
    })();
  };

  const retryParent = (): void => {
    if (busy || disabled || !pendingParent || catId == null) return;
    const target = pendingParent;
    const targetCatId = catId;
    void (async () => {
      const ok = await loadView(targetCatId, target.path);
      if (ok) {
        setPendingParent(null);
        setHistory(target.nextHistory);
      }
    })();
  };

  const setEdit = (item: WadameshWebSettingsItem, value: string): void => {
    const original = defaultItemValue(item);
    setEdits((prev) => {
      const entries = Object.entries(prev).filter(([index]) => Number(index) !== item.i);
      if (value !== original) entries.push([String(item.i), value]);
      return Object.fromEntries(entries);
    });
  };

  async function runWith(
    payload: RunPayload,
    itemList: WadameshWebSettingsItem[],
    askDepth = 0,
  ): Promise<void> {
    if (catId == null) return;
    const targetCatId = catId;
    const sessSeq = sessionSeqRef.current;
    const reqSeq = ++requestSeqRef.current;
    const path = view?.p ?? history[history.length - 1]?.path ?? '-';
    const itemCount = view?.n ?? itemList.length;
    setBusy(true);
    setBusyLabel(t('meshcoreCompanionCli.wadamesh.saving'));
    setErrorText('');
    try {
      const res = await request(activeUrl, {
        op: 'run',
        catId: targetCatId,
        path,
        index: payload.index,
        itemCount,
        confirm: payload.confirm,
        changes: payload.changes,
      });
      if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return;
      if (!res.ok) {
        if (res.sessionLost) {
          handleRequestFailure(res);
          return;
        }
        setErrorText(res.error);
        if (res.stalePage) {
          setEdits({});
          await fetchViewInto(activeUrl, targetCatId, path, reqSeq, sessSeq);
        }
        return;
      }
      if (res.kind !== 'run') {
        setErrorText(t('meshcoreCompanionCli.wadamesh.requestFailed'));
        return;
      }
      const result = res.data;
      if (result.kind === 'view') {
        setHistory((prev) => [...prev, { path: result.view.p, title: result.view.ti }]);
        setView(result.view);
        setItems(result.items);
        setEdits({});
        return;
      }
      if (result.kind === 'err') {
        setErrorText(result.message);
        if (/chang/i.test(result.message)) {
          setEdits({});
          await fetchViewInto(activeUrl, targetCatId, path, reqSeq, sessSeq);
        }
        return;
      }
      if (result.kind === 'ask') {
        if (!result.granted) {
          setErrorText(t('meshcoreCompanionCli.wadamesh.notAllowed'));
          if (result.applied) {
            setEdits({});
            await fetchViewInto(activeUrl, targetCatId, path, reqSeq, sessSeq);
          }
          return;
        }
        if (askDepth >= 1) {
          setErrorText(t('meshcoreCompanionCli.wadamesh.requestFailed'));
          return;
        }
        const changes = result.applied
          ? filterStepChanges(payload.changes, itemList)
          : payload.changes;
        if (result.applied) setEdits((prev) => filterStepEdits(prev, itemList));
        await runWith({ ...payload, confirm: true, changes }, itemList, askDepth + 1);
        return;
      }
      if (result.kind === 'confirm') {
        const targetItem = itemList.find((entry) => entry.i === payload.index);
        setPendingConfirm({
          message: result.message,
          applied: result.applied,
          danger: targetItem?.kd === 2,
          request: payload,
          items: itemList,
        });
        return;
      }
      if (result.kind === 'done') {
        setEdits({});
        if (result.alert) onToast?.(result.alert, result.partial ? 'error' : 'success');
        else if (result.partial) onToast?.(t('meshcoreCompanionCli.wadamesh.partial'), 'error');
        else if (result.opened) {
          onToast?.(t('meshcoreCompanionCli.wadamesh.openedOnDevice'), 'error');
        } else if (payload.index < 0)
          onToast?.(t('meshcoreCompanionCli.wadamesh.saved'), 'success');
        let nextHistory = history;
        const closedChild = result.closed && history.length > 1;
        if (closedChild) nextHistory = history.slice(0, -1);
        const targetPath = nextHistory[nextHistory.length - 1]?.path ?? '-';
        const ok = await fetchViewInto(activeUrl, targetCatId, targetPath, reqSeq, sessSeq);
        if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return;
        if (ok) setHistory(nextHistory);
        else if (closedChild) setPendingParent({ path: targetPath, nextHistory });
      }
    } catch (e: unknown) {
      if (requestSeqRef.current !== reqSeq || sessionSeqRef.current !== sessSeq) return;
      console.debug('[WadameshWebSettings] run failed ' + errLikeToLogString(e));
      setErrorText(t('meshcoreCompanionCli.wadamesh.requestFailed'));
    } finally {
      if (requestSeqRef.current === reqSeq && sessionSeqRef.current === sessSeq) {
        setBusy(false);
        setBusyLabel('');
      }
    }
  }

  const handleAction = (item: WadameshWebSettingsItem, dangerConfirm = false): void => {
    if (busy || disabled) return;
    if (item.kd === 2 && !dangerConfirm) {
      const changes = editsToChanges(edits);
      setPendingConfirm({
        message: t('meshcoreCompanionCli.wadamesh.dangerConfirm'),
        applied: false,
        danger: true,
        request: { index: item.i, confirm: true, changes },
        items,
      });
      return;
    }
    void runWith({ index: item.i, confirm: dangerConfirm, changes: editsToChanges(edits) }, items);
  };

  const saveChanges = (): void => {
    if (busy || disabled || Object.keys(edits).length === 0) return;
    void runWith({ index: -1, confirm: false, changes: editsToChanges(edits) }, items);
  };

  const handleConfirmAccept = (): void => {
    if (!pendingConfirm || busy || disabled) return;
    const pending = pendingConfirm;
    setPendingConfirm(null);
    const changes = pending.applied
      ? filterStepChanges(pending.request.changes, pending.items)
      : pending.request.changes;
    if (pending.applied) setEdits((prev) => filterStepEdits(prev, pending.items));
    void runWith({ ...pending.request, confirm: true, changes }, pending.items);
  };

  const handleConfirmCancel = (): void => {
    if (!pendingConfirm) return;
    const pending = pendingConfirm;
    setPendingConfirm(null);
    if (pending.applied && catId != null) {
      setEdits({});
      void loadView(catId, view?.p ?? history[history.length - 1]?.path ?? '-');
    }
  };

  const chooseTile = (group: WadameshWebSettingsItem[], item: WadameshWebSettingsItem): void => {
    if (item.d === 1) return;
    setEdits((prev) => {
      const groupIndexes = new Set(group.map((entry) => entry.i));
      const entries = Object.entries(prev).filter(([index]) => !groupIndexes.has(Number(index)));
      if (item.i !== defaultSelectedTileId(group)) {
        entries.push([String(item.i), '1']);
      }
      return Object.fromEntries(entries);
    });
  };

  const busyOrDisabled = busy || disabled;
  const itemGroups = useMemo(() => {
    const map = new Map<string, WadameshWebSettingsItem[]>();
    for (const item of items) {
      if (item.k !== 'tile' && item.k !== 'dot') continue;
      const key = tileGroupKey(item);
      const group = map.get(key) ?? [];
      group.push(item);
      map.set(key, group);
    }
    return map;
  }, [items]);

  const renderTileGroup = (group: WadameshWebSettingsItem[]) => {
    const isDots = group[0]?.k === 'dot';
    const pickOne =
      group.length > 1 &&
      (isDots ||
        group.some((item) => item.on === 1) ||
        group.some((item) => (item.bw ?? 0) !== (group[0]?.bw ?? 0)));
    if (!pickOne) {
      return group.map((item) => {
        if (item.sv) return null;
        return (
          <div key={item.i} className="flex items-center justify-between gap-3 text-xs">
            <span className="text-ink-300 whitespace-pre-line">{item.s}</span>
            <button
              type="button"
              disabled={busyOrDisabled || item.d === 1}
              onClick={() => {
                handleAction(item);
              }}
              className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border px-2 py-1 disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.wadamesh.open')}
            </button>
          </div>
        );
      });
    }
    const defaultSelected = defaultSelectedTileId(group);
    const editedSelected = group.find((item) => edits[item.i] !== undefined)?.i ?? null;
    const selected = editedSelected ?? defaultSelected;
    if (isDots) {
      return (
        <div className="flex flex-wrap gap-2">
          {group.map((item) => {
            const color = String(item.c ?? '');
            const isSelected = selected === item.i;
            return (
              <button
                key={item.i}
                type="button"
                disabled={busyOrDisabled || item.d === 1}
                aria-label={t('meshcoreCompanionCli.wadamesh.swatchOption', { color })}
                aria-pressed={isSelected}
                onClick={() => {
                  chooseTile(group, item);
                }}
                className={`h-7 w-7 rounded-full border-2 disabled:opacity-40 ${
                  isSelected ? 'border-brand-green' : 'border-ink-600'
                }`}
                style={{ backgroundColor: color.startsWith('#') ? color : `#${color}` }}
              />
            );
          })}
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 gap-2">
        {group.map((item) => {
          const lines = (item.s ?? item.t ?? '').split('\n');
          const isSelected = selected === item.i;
          return (
            <button
              key={item.i}
              type="button"
              disabled={busyOrDisabled || item.d === 1}
              aria-pressed={isSelected}
              onClick={() => {
                chooseTile(group, item);
              }}
              className={`rounded-control border px-2 py-1.5 text-left text-xs whitespace-pre-line disabled:opacity-50 ${
                isSelected
                  ? 'border-brand-green bg-brand-green/10 text-ink-100'
                  : 'border-ink-700 text-ink-300 hover:bg-ink-800'
              }`}
            >
              <span className="font-medium">{lines[0]}</span>
              {lines.length > 1 && (
                <span className="text-muted block">{lines.slice(1).join('\n')}</span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const renderItem = (item: WadameshWebSettingsItem) => {
    const label = item.t ?? '';
    const help = item.h ?? '';
    const itemDisabled = busyOrDisabled || item.d === 1;
    switch (item.k) {
      case 'card':
        if (!label && !help) return null;
        return (
          <div key={`card-${item.i}`} className="pt-1">
            {label && <h4 className="text-ink-200 text-xs font-semibold">{label}</h4>}
            {help && <p className="text-muted mt-0.5 text-xs whitespace-pre-line">{help}</p>}
          </div>
        );
      case 'note':
        return (
          <p key={`note-${item.i}`} className="text-muted text-xs whitespace-pre-line">
            {item.s}
          </p>
        );
      case 'info':
        return (
          <div key={`info-${item.i}`} className="flex items-start justify-between gap-4 text-xs">
            <div className="min-w-0">
              {label && <div className="text-ink-200">{label}</div>}
              {help && <div className="text-muted text-2xs mt-0.5 whitespace-pre-line">{help}</div>}
            </div>
            <div className="text-ink-300 text-right font-mono whitespace-pre-line">{item.s}</div>
          </div>
        );
      case 'switch': {
        const checked =
          edits[item.i] !== undefined ? edits[item.i] !== '0' : defaultItemValue(item) === '1';
        return (
          <div key={`switch-${item.i}`}>
            <Switch
              checked={checked}
              disabled={itemDisabled}
              label={label}
              description={help || undefined}
              onChange={(next) => {
                setEdit(item, next ? '1' : '0');
              }}
            />
          </div>
        );
      }
      case 'choice': {
        const options = choiceOptions(item);
        const current = Number(edits[item.i] ?? defaultItemValue(item));
        return (
          <div key={`choice-${item.i}`} className="space-y-1">
            {label && <div className="text-ink-200 text-xs">{label}</div>}
            {help && <div className="text-muted text-2xs whitespace-pre-line">{help}</div>}
            <div className="flex flex-wrap gap-1" role="group" aria-label={label || undefined}>
              {options.map((option, optionIndex) => {
                const enabled = item.en?.[optionIndex] !== 0;
                const selected = current === optionIndex;
                return (
                  <button
                    key={`${item.i}-${optionIndex}`}
                    type="button"
                    disabled={itemDisabled || !enabled}
                    aria-pressed={selected}
                    onClick={() => {
                      setEdit(item, String(optionIndex));
                    }}
                    className={`rounded-control border px-2 py-1 text-xs disabled:opacity-40 ${
                      selected
                        ? 'border-brand-green bg-brand-green/10 text-ink-100'
                        : 'border-ink-700 text-ink-300 hover:bg-ink-800'
                    }`}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          </div>
        );
      }
      case 'drop': {
        const options = choiceOptions(item);
        const current = edits[item.i] ?? defaultItemValue(item);
        return (
          <div key={`drop-${item.i}`} className="space-y-1">
            <label className="text-ink-200 block text-xs">
              {label}
              <select
                value={current}
                disabled={itemDisabled}
                onChange={(event) => {
                  setEdit(item, event.target.value);
                }}
                className="border-ink-700 bg-ink-900 text-ink-100 mt-1 w-full rounded border px-2 py-1 text-xs"
              >
                {options.map((option, optionIndex) => (
                  <option key={`${item.i}-${optionIndex}`} value={String(optionIndex)}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            {help && <div className="text-muted text-2xs whitespace-pre-line">{help}</div>}
          </div>
        );
      }
      case 'slider': {
        const inputId = `wadamesh-web-slider-${item.i}`;
        const min = item.mn ?? 0;
        const max = item.mx ?? 100;
        const current = Number(edits[item.i] ?? defaultItemValue(item));
        return (
          <div key={`slider-${item.i}`} className="space-y-1">
            <label htmlFor={inputId} className="text-ink-200 block text-xs">
              {label}
            </label>
            <div className="mt-1 flex items-center gap-2">
              {item.lo && <span className="text-muted text-2xs">{item.lo}</span>}
              <input
                id={inputId}
                type="range"
                min={min}
                max={max}
                value={current}
                disabled={itemDisabled}
                aria-label={label || undefined}
                onChange={(event) => {
                  setEdit(item, event.target.value);
                }}
                className="accent-brand-green min-w-0 flex-1"
              />
              {item.hi && <span className="text-muted text-2xs">{item.hi}</span>}
              <output htmlFor={inputId} className="text-ink-300 w-14 text-right font-mono text-xs">
                {edits[item.i] ?? item.s ?? String(current)}
              </output>
            </div>
          </div>
        );
      }
      case 'field': {
        const inputId = `wadamesh-web-setting-${item.i}`;
        const value = edits[item.i] ?? defaultItemValue(item);
        const placeholder = item.pw
          ? item.set
            ? t('meshcoreCompanionCli.wadamesh.passwordUnchanged')
            : t('meshcoreCompanionCli.wadamesh.passwordNotSet')
          : item.ph;
        return (
          <div key={`field-${item.i}`} className="space-y-1">
            <label htmlFor={inputId} className="text-ink-200 block text-xs">
              {label}
            </label>
            <input
              id={inputId}
              type={item.pw ? 'password' : 'text'}
              inputMode={item.num ? 'decimal' : undefined}
              autoComplete="off"
              maxLength={Math.min(
                item.ml && item.ml > 0 ? item.ml : WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH,
                WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH,
              )}
              value={value}
              placeholder={placeholder}
              disabled={itemDisabled}
              onChange={(event) => {
                setEdit(item, event.target.value);
              }}
              className={`${INPUT_CLASS} w-full text-xs`}
            />
            {help && <p className="text-muted text-2xs whitespace-pre-line">{help}</p>}
          </div>
        );
      }
      case 'step': {
        const delta = Number(edits[item.i] ?? '0') || 0;
        const display = `${item.s ?? ''}${delta !== 0 ? ` (${delta > 0 ? '+' : ''}${delta})` : ''}`;
        return (
          <div key={`step-${item.i}`} className="flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0">
              {label && <div className="text-ink-200">{label}</div>}
              {help && <div className="text-muted text-2xs whitespace-pre-line">{help}</div>}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={itemDisabled}
                aria-label={`${t('meshcoreCompanionCli.wadamesh.stepDecrease')} ${label}`}
                onClick={() => {
                  setEdit(item, String(delta - 1));
                }}
                className="border-ink-700 text-ink-200 hover:bg-ink-800 h-7 w-7 rounded border text-sm disabled:opacity-50"
              >
                −
              </button>
              <span className="text-ink-100 min-w-16 text-center font-mono">{display}</span>
              <button
                type="button"
                disabled={itemDisabled}
                aria-label={`${t('meshcoreCompanionCli.wadamesh.stepIncrease')} ${label}`}
                onClick={() => {
                  setEdit(item, String(delta + 1));
                }}
                className="border-ink-700 text-ink-200 hover:bg-ink-800 h-7 w-7 rounded border text-sm disabled:opacity-50"
              >
                +
              </button>
            </div>
          </div>
        );
      }
      case 'swatch': {
        const colors = swatchColors(item);
        const current = Number(edits[item.i] ?? defaultItemValue(item));
        return (
          <div key={`swatch-${item.i}`} className="space-y-1">
            {label && <div className="text-ink-200 text-xs">{label}</div>}
            <div className="flex flex-wrap gap-2" role="group" aria-label={label || undefined}>
              {colors.map((color, colorIndex) => {
                const selected = current === colorIndex;
                return (
                  <button
                    key={`${item.i}-${colorIndex}`}
                    type="button"
                    disabled={itemDisabled}
                    aria-label={t('meshcoreCompanionCli.wadamesh.swatchOption', { color })}
                    aria-pressed={selected}
                    onClick={() => {
                      setEdit(item, String(colorIndex));
                    }}
                    className={`h-7 w-7 rounded-full border-2 ${
                      selected ? 'border-brand-green' : 'border-ink-600'
                    }`}
                    style={{
                      backgroundColor: color.startsWith('#') ? color : `#${color}`,
                    }}
                  />
                );
              })}
            </div>
            {help && <div className="text-muted text-2xs whitespace-pre-line">{help}</div>}
          </div>
        );
      }
      case 'action':
      case 'button': {
        if (item.k === 'button' && item.sv) return null;
        const danger = item.kd === 2;
        const title = label || item.s || '';
        if (item.k === 'action') {
          return (
            <button
              key={`action-${item.i}`}
              type="button"
              disabled={itemDisabled}
              onClick={() => {
                handleAction(item);
              }}
              className={`hover:bg-ink-800/60 flex w-full items-start justify-between gap-3 rounded px-1 py-1.5 text-left text-xs disabled:opacity-50 ${
                danger ? 'text-red-300' : item.kd === 1 ? 'text-readable-green' : 'text-ink-200'
              }`}
            >
              <span className="min-w-0">
                <span className="block">{title}</span>
                {help && (
                  <span className="text-muted text-2xs mt-0.5 block whitespace-pre-line">
                    {help}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {item.s && !danger && (
                  <span className="text-muted text-2xs font-mono">{item.s}</span>
                )}
                {item.ch === 1 && <span aria-hidden="true">›</span>}
              </span>
            </button>
          );
        }
        return (
          <div key={`button-${item.i}`} className="flex justify-end">
            <button
              type="button"
              disabled={itemDisabled}
              onClick={() => {
                handleAction(item);
              }}
              className={`rounded-control border px-3 py-1.5 text-xs disabled:opacity-50 ${
                danger
                  ? 'border-red-700 text-red-300 hover:bg-red-900/40'
                  : item.kd === 1
                    ? 'bg-brand-green text-app-bg hover:bg-brand-green/90 border-transparent'
                    : 'border-ink-700 text-ink-200 hover:bg-ink-800'
              }`}
            >
              {title}
            </button>
          </div>
        );
      }
      case 'tile':
      case 'dot':
        return null;
      default:
        return null;
    }
  };

  const renderedGroups = new Set<string>();
  const renderedItems = items.map((item) => {
    if (item.k === 'tile' || item.k === 'dot') {
      const key = tileGroupKey(item);
      if (renderedGroups.has(key)) return null;
      renderedGroups.add(key);
      const group = itemGroups.get(key) ?? [item];
      return (
        <div key={`group-${key}`} className="space-y-1">
          {renderTileGroup(group)}
        </div>
      );
    }
    return renderItem(item);
  });

  const currentCategory = categoryGroups
    .flatMap((group) => group.c)
    .find((category) => category.id === catId);
  const hasEdits = Object.keys(edits).length > 0;

  const authPanel = (() => {
    if (authView === 'ready') return null;
    if (authView === 'waiting' || authView === 'denied') {
      return (
        <div className="space-y-2 text-xs">
          <p className="text-muted" role="status">
            {authView === 'waiting'
              ? t('meshcoreCompanionCli.wadamesh.waiting')
              : t('meshcoreCompanionCli.wadamesh.denied')}
          </p>
          {authError && (
            <p className="text-xs text-red-400" role="alert">
              {authError}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-muted">{t('meshcoreCompanionCli.wadamesh.codeLabel')}</span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
                className={`${INPUT_CLASS} w-32 font-mono`}
              />
            </label>
            <button
              type="button"
              disabled={busy || !/^\d{6}$/.test(code.trim())}
              onClick={() => void submitCode()}
              className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.wadamesh.useCode')}
            </button>
            {authView === 'denied' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void retryConnect()}
                className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {t('meshcoreCompanionCli.wadamesh.retry')}
              </button>
            )}
          </div>
        </div>
      );
    }
    if (authView === 'connecting') {
      return (
        <p className="text-muted text-xs" role="status">
          {t('meshcoreCompanionCli.wadamesh.connecting')}
        </p>
      );
    }
    if (authView === 'error') {
      return (
        <div className="space-y-2 text-xs">
          <p className="text-xs text-red-400" role="alert">
            {authError || t('meshcoreCompanionCli.wadamesh.connectFailed')}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-muted">{t('meshcoreCompanionCli.wadamesh.addressLabel')}</span>
              <input
                type="text"
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value);
                }}
                placeholder={t('meshcoreCompanionCli.wadamesh.addressPlaceholder')}
                className={`${INPUT_CLASS} w-full text-xs`}
              />
            </label>
            <button
              type="button"
              disabled={busy || !address.trim()}
              onClick={() => void retryConnect()}
              className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.wadamesh.connect')}
            </button>
          </div>
        </div>
      );
    }
    // idle (no console address yet)
    return (
      <div className="space-y-2 text-xs">
        <p className="text-muted">{t('meshcoreCompanionCli.wadamesh.addressHint')}</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-muted">{t('meshcoreCompanionCli.wadamesh.addressLabel')}</span>
            <input
              type="text"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
              }}
              placeholder={t('meshcoreCompanionCli.wadamesh.addressPlaceholder')}
              className={`${INPUT_CLASS} w-full text-xs`}
            />
          </label>
          <button
            type="button"
            disabled={busy || !address.trim()}
            onClick={() => {
              startedUrlRef.current = address.trim();
              void authenticate(address);
            }}
            className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
          >
            {t('meshcoreCompanionCli.wadamesh.connect')}
          </button>
        </div>
      </div>
    );
  })();

  return (
    <fieldset
      data-setting-anchor="radio.companionCli.wadamesh"
      className="border-ink-600/80 space-y-3 rounded-lg border p-3"
    >
      <legend className="text-ink-200 px-1 text-sm font-medium">
        {t('meshcoreCompanionCli.wadamesh.heading')}
      </legend>
      <p className="text-muted text-xs">{t('meshcoreCompanionCli.wadamesh.description')}</p>
      {authPanel}
      {authView === 'ready' && (
        <div className="space-y-3 text-xs">
          {errorText && (
            <p className="text-xs text-red-400" role="alert">
              {errorText}
            </p>
          )}
          {cats?.dev && (
            <p className="text-muted text-2xs">
              {t('meshcoreCompanionCli.wadamesh.deviceLabel', { name: cats.dev })}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-muted">{t('meshcoreCompanionCli.wadamesh.pageLabel')}</span>
              <select
                value={catId == null ? '' : String(catId)}
                disabled={busyOrDisabled || categories.length === 0}
                onChange={(event) => {
                  const nextId = Number(event.target.value);
                  if (Number.isInteger(nextId)) selectCategory(nextId);
                }}
                className="border-ink-700 bg-ink-900 text-ink-100 rounded border px-2 py-1 text-xs"
              >
                {categoryGroups.map((group, groupIndex) => (
                  <optgroup key={`${groupIndex}-${group.t}`} label={group.t || undefined}>
                    {group.c.map((category) => (
                      <option key={category.id} value={String(category.id)}>
                        {category.l}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {history.length > 1 && (
              <button
                type="button"
                disabled={busyOrDisabled}
                onClick={goBack}
                className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {t('meshcoreCompanionCli.wadamesh.back')}
              </button>
            )}
            <button
              type="button"
              disabled={busyOrDisabled || (catId == null && !activeUrl)}
              onClick={() => {
                if (pendingParent) {
                  retryParent();
                  return;
                }
                if (catId != null) void loadView(catId, view?.p ?? '-');
                else void loadCategories(activeUrl);
              }}
              className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {t('meshcoreCompanionCli.wadamesh.refresh')}
            </button>
          </div>
          {busy && (
            <p className="text-muted text-xs" role="status">
              {busyLabel || t('meshcoreCompanionCli.wadamesh.loading')}
            </p>
          )}
          {categories.length === 0 && !busy && cats !== null && (
            <p className="text-muted text-xs">{t('meshcoreCompanionCli.wadamesh.noPages')}</p>
          )}
          {pendingParent && (
            <div className="flex flex-wrap items-center gap-2" role="status">
              <span className="text-muted text-xs">
                {t('meshcoreCompanionCli.wadamesh.parentRetryHint')}
              </span>
              <button
                type="button"
                disabled={busyOrDisabled}
                onClick={retryParent}
                className="border-ink-600 text-ink-200 hover:bg-ink-800 rounded-control border px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {t('meshcoreCompanionCli.wadamesh.retry')}
              </button>
            </div>
          )}
          {view && !pendingParent && (
            <div className="space-y-3">
              <div className="border-ink-800 space-y-3 border-t pt-2">{renderedItems}</div>
              <div className="border-ink-800 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                <span className="text-muted text-2xs">{currentCategory?.l ?? view.ti}</span>
                <button
                  type="button"
                  disabled={busyOrDisabled || !hasEdits}
                  onClick={saveChanges}
                  className="bg-brand-green text-app-bg hover:bg-brand-green/90 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  {t('meshcoreCompanionCli.wadamesh.save')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {pendingConfirm && (
        <ConfirmModal
          title={t('meshcoreCompanionCli.wadamesh.confirmTitle')}
          message={pendingConfirm.message}
          confirmLabel={t('meshcoreCompanionCli.wadamesh.confirm')}
          danger={pendingConfirm.danger}
          confirmDisabled={busyOrDisabled}
          onConfirm={handleConfirmAccept}
          onCancel={handleConfirmCancel}
        />
      )}
    </fieldset>
  );
}
