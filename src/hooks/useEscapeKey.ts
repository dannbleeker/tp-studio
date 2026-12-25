import { useEscapeLayer } from './escapeLayers';

/**
 * Session 87 (S23) — shared Escape-key handler hook for modals, dialogs, and
 * slide-in panels, so they don't each drift on preventDefault / enablement.
 *
 * Built on the escape-layer stack: with several surfaces open, one press closes
 * only the topmost, and the global cascade stays out of the way.
 *
 * The CreationWizard "Esc-armed" pattern (double-Esc to discard a non-empty
 * draft) stays on its own; it owns a textarea handler and calls
 * `preventDefault`, which every layer respects.
 *
 * @example
 *   useEscapeKey(open, close);
 */
export const useEscapeKey = (enabled: boolean, handler: () => void): void => {
  useEscapeLayer(enabled, handler);
};
