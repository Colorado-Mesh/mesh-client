import { CircleCheck, CircleX, Info, Siren, TriangleAlert } from 'lucide-react-motion';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { getHelpTopic } from '@/shared/helpTopics';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { requestOpenTroubleshoot } from '../lib/openTroubleshootRequest';

export type ToastType = 'success' | 'error' | 'warning' | 'info' | 'emergency';

const TOAST_ICON: Record<ToastType, typeof Info> = {
  success: CircleCheck,
  error: CircleX,
  warning: TriangleAlert,
  info: Info,
  emergency: Siren,
};

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface Toast {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
  action?: ToastAction;
  secondaryAction?: ToastAction;
  helpTopicId?: string;
  protocol?: MeshProtocol;
}

export interface PushAppToastOptions {
  action?: ToastAction;
  secondaryAction?: ToastAction;
  /** When set and secondaryAction is omitted, auto-attach Troubleshoot. */
  helpTopicId?: string;
  /** Protocol that produced the error (Troubleshoot context when opening from the toast). */
  protocol?: MeshProtocol;
}

interface ToastContextValue {
  addToast: (
    message: string,
    type?: ToastType,
    duration?: number,
    options?: PushAppToastOptions,
  ) => void;
}

type ToastFn = (
  message: string,
  type?: ToastType,
  duration?: number,
  options?: PushAppToastOptions,
) => void;

const ToastContext = createContext<ToastContextValue>({
  addToast: () => {},
});

/** Module bridge so non-React code (runtimes, lib) can surface toasts when the provider is mounted. */
let externalAddToast: ToastFn | null = null;

export function pushAppToast(
  message: string,
  type: ToastType = 'info',
  duration = 4000,
  options?: PushAppToastOptions,
): void {
  externalAddToast?.(message, type, duration, options);
}

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextIdRef = useRef(0);

  const addToast = useCallback(
    (message: string, type: ToastType = 'info', duration = 4000, options?: PushAppToastOptions) => {
      const id = nextIdRef.current++;
      setToasts((prev) => [
        ...prev,
        {
          id,
          message,
          type,
          duration,
          action: options?.action,
          secondaryAction: options?.secondaryAction,
          ...(options?.helpTopicId && !options.secondaryAction
            ? { helpTopicId: options.helpTopicId, protocol: options.protocol }
            : {}),
        },
      ]);
    },
    [],
  );

  useEffect(() => {
    externalAddToast = addToast;
    return () => {
      if (externalAddToast === addToast) externalAddToast = null;
    };
  }, [addToast]);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const contextValue = useMemo(() => ({ addToast }), [addToast]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      {/* Toast container, bottom right, above the status bar and the phone-width bottom nav. */}
      <div
        data-toast-stack=""
        className="pointer-events-none fixed right-4 bottom-[calc(var(--shell-bottom-chrome,0px)+0.75rem)] z-50 flex flex-col gap-2"
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={removeToast} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dismiss = useCallback(() => {
    clearTimeout(timerRef.current);
    setVisible(false);
    dismissTimerRef.current = setTimeout(() => {
      onDismiss(toast.id);
    }, 300);
  }, [onDismiss, toast.id]);

  useEffect(() => {
    // Slide in
    const rafId = requestAnimationFrame(() => {
      setVisible(true);
    });
    // Auto-dismiss
    timerRef.current = setTimeout(dismiss, toast.duration);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timerRef.current);
      clearTimeout(dismissTimerRef.current);
    };
  }, [toast, dismiss]);

  const Icon = TOAST_ICON[toast.type];

  const colors = {
    success: 'bg-green-950/90 border-green-500 text-green-200',
    error: 'bg-red-900/90 border-red-600 text-red-200',
    warning: 'bg-orange-900/90 border-orange-600 text-orange-200',
    info: 'bg-deep-black/90 border-ink-600 text-ink-200',
    emergency: 'bg-red-900/95 border-red-500 text-red-100',
  }[toast.type];

  const liveRole = toast.type === 'error' || toast.type === 'emergency' ? 'alert' : 'status';

  const helpSecondary: ToastAction | undefined =
    !toast.secondaryAction && toast.helpTopicId
      ? {
          label: t('help.toastTroubleshoot'),
          onClick: () => {
            const topicId = toast.helpTopicId!;
            requestOpenTroubleshoot({
              topicId,
              tab: getHelpTopic(topicId) ? 'browse' : 'now',
              protocol: toast.protocol,
            });
          },
        }
      : undefined;
  const secondaryAction = toast.secondaryAction ?? helpSecondary;

  return (
    <div
      role={liveRole}
      aria-atomic="true"
      className={`shadow-level-3 pointer-events-auto flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm backdrop-blur-sm transition-all duration-300 ${colors} ${
        visible ? 'translate-x-0 opacity-100' : 'translate-x-8 opacity-0'
      }`}
    >
      <Icon aria-hidden className="h-4 w-4 shrink-0" />
      <span className="flex-1">{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            dismiss();
          }}
          aria-label={toast.action.label}
          className="ml-1 shrink-0 rounded border border-current/40 px-2 py-0.5 text-xs font-medium hover:bg-white/10"
        >
          {toast.action.label}
        </button>
      ) : null}
      {secondaryAction ? (
        <button
          type="button"
          onClick={() => {
            secondaryAction.onClick();
            dismiss();
          }}
          aria-label={secondaryAction.label}
          className="ml-1 shrink-0 rounded border border-current/40 px-2 py-0.5 text-xs font-medium hover:bg-white/10"
        >
          {secondaryAction.label}
        </button>
      ) : null}
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('common.dismiss')}
        className="text-muted hover:text-ink-200 ml-2 shrink-0 text-xs font-medium"
      >
        {t('common.dismiss')}
      </button>
    </div>
  );
}
