import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeepInPlace } from './use-keep-in-place';

// jsdom has no layout and no ResizeObserver: the anchor's position and the observer are faked.
let anchorTop = 0;
let fireResize: () => void = () => undefined;

class FakeResizeObserver {
  constructor(callback: () => void) {
    fireResize = callback;
  }
  observe() {
    /* the test fires the callback itself */
  }
  disconnect() {
    fireResize = () => undefined;
  }
}

function Harness() {
  const content = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  useKeepInPlace(anchor, content);
  return (
    <div>
      <div ref={content}>chat</div>
      <div
        ref={(element) => {
          anchor.current = element;
          if (element) {
            element.getBoundingClientRect = () => ({ top: anchorTop }) as DOMRect;
          }
        }}
      >
        input
      </div>
    </div>
  );
}

describe('useKeepInPlace', () => {
  const scrollBy = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    window.scrollBy = scrollBy;
    window.innerHeight = 800;
    scrollBy.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scrolls by the amount the content above pushed the anchor down', () => {
    anchorTop = 500;
    render(<Harness />);
    anchorTop = 900; // the confirm card (400px) appeared above
    fireResize();
    expect(scrollBy).toHaveBeenCalledWith({ top: 400, behavior: 'instant' });
  });

  it('also follows content that shrinks', () => {
    anchorTop = 500;
    render(<Harness />);
    anchorTop = 380;
    fireResize();
    expect(scrollBy).toHaveBeenCalledWith({ top: -120, behavior: 'instant' });
  });

  it('does nothing when the anchor was off screen (the user scrolled away)', () => {
    anchorTop = 1200;
    render(<Harness />);
    anchorTop = 1600;
    fireResize();
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it('remembers scrolling by the user, so only later growth is corrected', () => {
    anchorTop = 500;
    render(<Harness />);
    anchorTop = 300; // the user scrolled down 200px
    window.dispatchEvent(new Event('scroll'));
    anchorTop = 350;
    fireResize();
    expect(scrollBy).toHaveBeenCalledWith({ top: 50, behavior: 'instant' });
  });

  it('does nothing without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    anchorTop = 500;
    expect(() => render(<Harness />)).not.toThrow();
  });
});
