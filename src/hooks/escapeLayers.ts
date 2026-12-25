import { useCallback, useEffect, useRef } from 'react';
import { isImeComposing } from './keyboardUtils';

/**
 * Stack of the dismissable surfaces that own their Escape handling (dialogs,
 * menus). Window listener order can't decide who is topmost — a lazy dialog
 * registers AFTER the global cascade — so the stack does: only the top layer
 * reacts, and the cascade stands down while any layer is mounted.
 */
const layers: symbol[] = [];

export const hasEscapeLayer = (): boolean => layers.length > 0;

/** Returns a check for "is this layer on top right now".
 *
 *  While `enabled`, Escape dismisses via `onEscape` if this is the top layer and
 *  nothing nearer the target (a field, a popup) has already consumed the key. */
export function useEscapeLayer(enabled: boolean, onEscape: () => void): () => boolean {
  // A ref so an inline callback doesn't re-push the layer (which would reorder
  // the stack on every parent re-render).
  const handlerRef = useRef(onEscape);
  handlerRef.current = onEscape;
  const tokenRef = useRef<symbol | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const token = Symbol('escape-layer');
    tokenRef.current = token;
    layers.push(token);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || isImeComposing(e)) return;
      if (layers[layers.length - 1] !== token) return;
      e.preventDefault();
      handlerRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      layers.splice(layers.indexOf(token), 1);
    };
  }, [enabled]);

  return useCallback(() => layers[layers.length - 1] === tokenRef.current, []);
}
