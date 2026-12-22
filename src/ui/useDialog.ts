import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
/** Open windows, the one on top last: only that one reacts to keys. */
const open: object[] = [];

/**
 * What every window needs for keyboards and VoiceOver: the focus moves into it, stays there while
 * it is open, and goes back to where it was. Escape closes the window on top (`onClose`).
 * Put the returned ref on the element with role="dialog" and tabIndex={-1}.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(onClose?: () => void): RefObject<T> {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = {};
    const before = document.activeElement as HTMLElement | null;
    open.push(me);
    const box = ref.current;
    // Not to a field by itself: on the iPad that would open the keyboard. Windows that ask for a
    // text focus it themselves.
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me || !box) return;
      if (e.key === 'Escape' && close.current) {
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return e.preventDefault();
      const now = document.activeElement;
      if (!box.contains(now) || now === (e.shiftKey ? first : last) || (now === box && e.shiftKey)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      open.splice(open.indexOf(me), 1);
      if (before?.isConnected && (document.activeElement === document.body || box?.contains(document.activeElement) || !document.activeElement)) before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
