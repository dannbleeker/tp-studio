import clsx from 'clsx';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useDocumentStore } from '@/store';

const ICONS = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
} as const;

const STYLES = {
  info: 'border-neutral-200 bg-white text-neutral-800 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-200',
  success:
    'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/40 dark:bg-emerald-950/60 dark:text-emerald-200',
  error:
    'border-red-200 bg-red-50 text-red-800 dark:border-red-900/40 dark:bg-red-950/60 dark:text-red-200',
} as const;

/**
 * Session 88 (S14) — toasts can now carry an optional `action` button
 * (e.g. Undo on template load). Clicking the action fires the stored
 * callback and immediately dismisses the toast so the affordance
 * doesn't linger after it's used. The button only renders when
 * `toast.action` is set; existing toasts without an action render
 * exactly as before.
 */
export function Toaster() {
  const toasts = useDocumentStore((s) => s.toasts);
  const dismiss = useDocumentStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      data-component="toaster"
      // Session 92 UI tidy S9 — bumped from `bottom-6` (24 px) to
      // `bottom-20` (80 px) so the centered toast layer clears the
      // React Flow Controls bar at bottom-left. Session 87 already
      // moved Controls out of bottom-center, but on narrow viewports
      // a wide-text toast still overlapped the Controls / MiniMap
      // stack. 80 px = ~32 px Controls height + ~32 px MiniMap
      // height + breathing room.
      // `w-max`: from `left-1/2` it would shrink to the half screen that is left.
      className="pointer-events-none fixed bottom-20 left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2"
    >
      {toasts.map((t) => {
        const Icon = ICONS[t.kind];
        return (
          <output
            key={t.id}
            className={clsx(
              'pointer-events-auto flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg',
              STYLES[t.kind]
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{t.message}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action?.run();
                  dismiss(t.id);
                }}
                className={clsx(
                  'ml-1 rounded-xs px-2 py-1 font-semibold text-[11px] uppercase tracking-wide transition',
                  t.action.prominent
                    ? // Session 91 — filled call-to-action. White text on a
                      // toast-kind-tinted background pulls the eye to the
                      // action when the toast itself is informational
                      // (e.g. PWA "New version available → Refresh now").
                      'bg-accent-600 text-white shadow-xs hover:bg-accent-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-400 focus-visible:outline-offset-2 dark:bg-accent-500 dark:hover:bg-accent-400'
                    : 'border border-current/30 hover:bg-current/10'
                )}
              >
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="ml-1 rounded-sm p-0.5 opacity-60 transition hover:opacity-100"
              aria-label="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </output>
        );
      })}
    </div>
  );
}
