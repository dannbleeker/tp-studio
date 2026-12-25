import { useEffect, useState } from 'react';
import { isEditableTarget, isInteractiveTarget } from '@/hooks/keyboardUtils';

/**
 * Whether Alt and Space are held down right now.
 *
 * Not React Flow's `useKeyPress`: that one keeps a set of pressed keys and only
 * matches when the set is exactly the one key. Holding Ctrl as well breaks it, and
 * so does typing "?": Shift is let go first, the release arrives as "/", and the
 * "?" stays in the set for ever.
 */
export const useHeldKeys = (): { alt: boolean; space: boolean } => {
  const [alt, setAlt] = useState(false);
  const [space, setSpace] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const down = e.type === 'keydown';
      // Space opens a drop-down list, which then swallows the release.
      const typing = isEditableTarget(e.target) || e.target instanceof HTMLSelectElement;
      setAlt(e.altKey);
      // Windows browsers would put the focus in their menu.
      if (down && e.key === 'Alt' && !typing) e.preventDefault();
      if (e.code !== 'Space') return;
      setSpace(down && !typing);
      // Keep the page from scrolling, but let Space press a button.
      if (down && !typing && !isInteractiveTarget(e.target)) e.preventDefault();
    };
    const release = () => {
      setAlt(false);
      setSpace(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    // Neither a window switch nor a menu delivers the release.
    window.addEventListener('blur', release);
    window.addEventListener('contextmenu', release);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', release);
      window.removeEventListener('contextmenu', release);
    };
  }, []);
  return { alt, space };
};
