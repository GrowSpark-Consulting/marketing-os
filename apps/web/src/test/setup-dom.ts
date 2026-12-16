/**
 * Setup for component tests (the "dom" Vitest project, *.test.tsx). Vitest globals are off, so
 * Testing Library cannot register its own cleanup: unmount after every test here instead.
 */
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/**
 * jsdom (31.x) has an HTMLDialogElement without showModal() or close(). This adds the parts of
 * the browser behaviour our Modal relies on: `open`, the `close` event, and Escape firing a
 * cancelable `cancel` event that closes the dialog unless prevented. Focus trapping and the
 * inert page behind the dialog are browser features and are not simulated.
 */
if (typeof HTMLDialogElement !== 'undefined' && !('showModal' in HTMLDialogElement.prototype)) {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    },
    show: {
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    },
    close: {
      value(this: HTMLDialogElement) {
        if (!this.hasAttribute('open')) return;
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      },
    },
  });
  if (!Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'open')?.get) {
    Object.defineProperty(HTMLDialogElement.prototype, 'open', {
      get(this: HTMLDialogElement) {
        return this.hasAttribute('open');
      },
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const dialog = [...document.querySelectorAll('dialog')].find((d) => d.open);
    if (!dialog) return;
    const cancel = new Event('cancel', { cancelable: true });
    if (dialog.dispatchEvent(cancel)) dialog.close();
  });
}
