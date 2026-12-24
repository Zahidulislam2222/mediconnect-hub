import { useRef } from 'react';

interface FocusHandlers { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }

/**
 * Gives the focus back to the control that opened a dialog. Radix does this only for its own trigger element; a dialog
 * opened from page state would leave the keyboard user at the top of the page.
 */
export function useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus }: FocusHandlers): Required<FocusHandlers> {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: event => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: event => {
      onCloseAutoFocus?.(event);
      // An opener that is gone, such as a closed menu's item, leaves the choice to Radix.
      if (event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}
