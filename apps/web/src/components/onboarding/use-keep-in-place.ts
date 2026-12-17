'use client';

import { type RefObject, useEffect } from 'react';

type Scroller = HTMLElement | Window;

/** The nearest ancestor that scrolls vertically, or the window. */
export function scrollParentOf(element: HTMLElement): Scroller {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return window;
}

function viewportOf(scroller: Scroller): { top: number; bottom: number } {
  if (scroller === window || !('getBoundingClientRect' in scroller)) {
    return { top: 0, bottom: window.innerHeight };
  }
  const rect = scroller.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom };
}

/**
 * Keeps `anchor` at the same place on screen when `content` above it changes height: the website
 * scan's confirm card appearing in the chat, or new chat bubbles, must not push the question the
 * user is answering down the page. Only while the anchor is on screen: if the user has scrolled
 * away (to read the card), nothing moves. The anchor's own subtree should set
 * `overflow-anchor: none`, so the browser's scroll anchoring does not correct twice.
 */
export function useKeepInPlace(
  anchor: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const anchorElement = anchor.current;
    const contentElement = content.current;
    if (!anchorElement || !contentElement || typeof ResizeObserver === 'undefined') return;

    const scroller = scrollParentOf(anchorElement);
    let lastTop = anchorElement.getBoundingClientRect().top;

    const remember = () => {
      lastTop = anchorElement.getBoundingClientRect().top;
    };

    const observer = new ResizeObserver(() => {
      const top = anchorElement.getBoundingClientRect().top;
      const delta = top - lastTop;
      const view = viewportOf(scroller);
      const wasOnScreen = lastTop >= view.top && lastTop < view.bottom;
      if (delta !== 0 && wasOnScreen) scroller.scrollBy({ top: delta, behavior: 'instant' });
      remember();
    });
    observer.observe(contentElement);
    scroller.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('resize', remember, { passive: true });

    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', remember);
      window.removeEventListener('resize', remember);
    };
  }, [anchor, content]);
}
