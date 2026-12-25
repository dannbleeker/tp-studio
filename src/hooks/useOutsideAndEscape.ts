import { type RefObject, useEffect } from 'react';
import { useEscapeLayer } from './escapeLayers';

/**
 * While `active` is true, calls `onDismiss` when the user:
 *   - presses Escape, or
 *   - clicks anywhere outside the element referenced by `containerRef`.
 *
 * Useful for popovers, context menus, and dialogs that should dismiss on
 * outside interaction without each component reimplementing the listener
 * + cleanup boilerplate.
 */
export function useOutsideAndEscape(
  containerRef: RefObject<HTMLElement | null>,
  onDismiss: () => void,
  active: boolean
): void {
  const isTopLayer = useEscapeLayer(active, onDismiss);

  useEffect(() => {
    if (!active) return undefined;

    const onMouseDown = (e: MouseEvent) => {
      // A confirm stacked on a dialog is "outside" it, but the click is the confirm's.
      if (!isTopLayer()) return;
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [active, containerRef, onDismiss, isTopLayer]);
}
