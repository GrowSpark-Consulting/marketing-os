// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const APP = '424242424242';
/** A fresh module each time: it loads the SDK only once. */
const load = () => import('./meta-payment-window');
const script = () => document.querySelector<HTMLScriptElement>('script[src*="facebook"]');

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  script()?.remove();
  delete window.FB;
  vi.restoreAllMocks();
});

describe('Meta’s SDK', () => {
  it.each([undefined, '', 'abc', '12"></script>'])(
    'is not loaded for the app ID %j',
    async (id) => {
      const { loadMetaSdk } = await load();
      expect(await loadMetaSdk(id)).toBeNull();
      expect(script()).toBeNull();
    },
  );

  it('is loaded once, from Meta only, without a cookie', async () => {
    const { loadMetaSdk } = await load();
    const first = loadMetaSdk(APP);
    const second = loadMetaSdk(APP);
    expect(document.querySelectorAll('script[src*="facebook"]')).toHaveLength(1);
    expect(script()?.src).toBe('https://connect.facebook.net/en_US/sdk.js');
    const sdk = { init: vi.fn(), ui: vi.fn() };
    window.FB = sdk;
    script()?.onload?.(new Event('load'));
    expect(await first).toBe(sdk);
    expect(await second).toBe(sdk);
    expect(sdk.init).toHaveBeenCalledExactlyOnceWith({
      appId: APP,
      version: 'v27.0',
      xfbml: false,
      cookie: false,
    });
  });

  it('may be blocked, and is tried again later', async () => {
    const { loadMetaSdk } = await load();
    const blocked = loadMetaSdk(APP);
    script()?.onerror?.(new Event('error'));
    expect(await blocked).toBeNull();
    expect(script()).toBeNull();
    void loadMetaSdk(APP);
    expect(script()).not.toBeNull();
  });
});

describe('the window', () => {
  it('is Meta’s payment dialog for this ad account, and reports its closing once', async () => {
    const { openPaymentWindow } = await load();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const ui = vi.fn<NonNullable<typeof window.FB>['ui']>();
    const onReturn = vi.fn();
    openPaymentWindow({ init: vi.fn(), ui }, '1234567890', onReturn);
    expect(open).not.toHaveBeenCalled();
    const [options, onClose] = ui.mock.calls[0] ?? [];
    expect(options).toEqual({
      method: 'ads_payment',
      account_id: '1234567890',
      display: 'popup',
    });
    expect(onReturn).not.toHaveBeenCalled();
    onClose?.();
    onClose?.();
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('falls back to the billing page when the SDK refuses', async () => {
    const { openPaymentWindow } = await load();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const ui = () => {
      throw new Error('refused');
    };
    const onReturn = vi.fn();
    openPaymentWindow({ init: vi.fn(), ui }, '1234567890', onReturn);
    expect(open).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the page is left', async () => {
    const { openPaymentWindow } = await load();
    vi.spyOn(window, 'open').mockReturnValue(null);
    const onReturn = vi.fn();
    openPaymentWindow(null, '1234567890', onReturn)?.();
    window.dispatchEvent(new Event('focus'));
    expect(onReturn).not.toHaveBeenCalled();
  });

  it.each(['', 'act_1', '1&next=https://evil.example', '//evil.example'])(
    'opens nothing for %j',
    async (id) => {
      const { billingPageUrl, openPaymentWindow } = await load();
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      expect(billingPageUrl(id)).toBeNull();
      expect(openPaymentWindow(null, id, vi.fn())).toBeNull();
      expect(open).not.toHaveBeenCalled();
    },
  );
});
