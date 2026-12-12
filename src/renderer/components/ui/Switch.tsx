import type { ReactNode } from 'react';
import { useId } from 'react';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  /** Muted second line under the label. */
  description?: ReactNode;
  disabled?: boolean;
  /**
   * In-flight action: non-interactive with wait cursor, not the prohibited "blocked" disabled look.
   * Ignored when `disabled` is true.
   */
  busy?: boolean;
}

/** On/off setting row: label left, `role="switch"` toggle right (Option B Connection). */
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  busy = false,
}: SwitchProps) {
  const labelId = useId();
  const descriptionId = useId();
  const inert = disabled || busy;
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-body text-ink-200">
          {label}
        </span>
        {description && (
          <span id={descriptionId} className="text-muted text-xs">
            {description}
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        aria-busy={busy && !disabled ? true : undefined}
        disabled={inert}
        onClick={() => {
          onChange(!checked);
        }}
        className={`focus-visible:outline-brand-green relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${
          disabled ? 'cursor-not-allowed opacity-50' : busy ? 'cursor-wait opacity-70' : ''
        } ${checked ? 'bg-brand-green' : 'bg-secondary-dark'}`}
      >
        {/* On: a dark thumb on the accent, the same pair as primary buttons, which the theme guards
            keep at 4.5:1 (a white thumb on the bright accent was about 1.5:1). */}
        <span
          aria-hidden="true"
          className={`absolute top-0.5 h-4 w-4 rounded-full transition-[left] ${
            checked ? 'bg-app-bg left-4.5' : 'bg-ink-300 left-0.5'
          }`}
        />
      </button>
    </div>
  );
}
