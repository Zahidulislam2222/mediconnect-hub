import { useEffect, type RefObject } from 'react';

/**
 * Keeps room under the page for a bar that floats at the bottom of the screen, so everything can be scrolled out from
 * behind it, also on a page that fits the screen exactly; a control focused with the keyboard stops above the bar.
 */
export function useReservedBottomSpace(bar: RefObject<HTMLElement>, shown: boolean): void {
  useEffect(() => {
    const element = bar.current;
    if (!shown || !element) return;
    const page = document.documentElement.style; const body = document.body.style;
    const before = { padding: body.paddingBottom, scroll: page.scrollPaddingBottom };
    const reserve = () => { body.paddingBottom = page.scrollPaddingBottom = `${Math.ceil(element.getBoundingClientRect().height)}px`; };
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(element);
    return () => { observer.disconnect(); body.paddingBottom = before.padding; page.scrollPaddingBottom = before.scroll; };
  }, [bar, shown]);
}
