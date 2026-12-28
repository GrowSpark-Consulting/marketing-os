/**
 * Meta's own window to add a payment method to an ad account (V1 plan 3.1, step 5). Card details are
 * typed on Facebook and never reach Marketing OS.
 *
 * - With NEXT_PUBLIC_META_APP_ID (public: it is in every Facebook sign-in address), it is the "Ads
 *   Payments Dialog" of Meta's JavaScript SDK (FB.ui, method `ads_payment`), which says when it closes.
 * - Without it, or when the SDK is blocked, it is the billing page of the ad account in Ads Manager, in a
 *   new tab. That tab cannot tell when it closes, so coming back to this page counts as closing it.
 *
 * Neither says whether a payment method was added: only the server's recheck does.
 */
const SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';
/** The Graph API version pinned by the server (D23). */
const SDK_VERSION = 'v27.0';
const APP_ID = /^\d{1,32}$/;
const AD_ACCOUNT_ID = /^\d{1,32}$/;

type FacebookSdk = {
  init: (options: { appId: string; version: string; xfbml: boolean; cookie: boolean }) => void;
  ui: (
    options: { method: 'ads_payment'; account_id: string; display: 'popup' },
    onClose: () => void,
  ) => void;
};
declare global {
  interface Window {
    FB?: FacebookSdk;
  }
}

let loading: Promise<FacebookSdk | null> | null = null;

/**
 * Loads Meta's SDK, once. Call it when the button appears: a browser only opens a window that directly
 * follows a click. Null when there is no app ID or the script did not load; a later call tries again.
 */
export function loadMetaSdk(
  appId = process.env.NEXT_PUBLIC_META_APP_ID,
): Promise<FacebookSdk | null> {
  if (appId === undefined || !APP_ID.test(appId)) return Promise.resolve(null);
  loading ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    const fail = () => {
      loading = null;
      script.remove();
      resolve(null);
    };
    script.onerror = fail;
    script.onload = () => {
      const sdk = window.FB;
      if (sdk === undefined) {
        fail();
        return;
      }
      sdk.init({ appId, version: SDK_VERSION, xfbml: false, cookie: false });
      resolve(sdk);
    };
    document.head.append(script);
  });
  return loading;
}

/** The billing page of an ad account in Ads Manager; null for anything that is not an account ID. */
export function billingPageUrl(adAccountExternalId: string): string | null {
  if (!AD_ACCOUNT_ID.test(adAccountExternalId)) return null;
  const url = new URL('https://www.facebook.com/ads/manager/account_settings/account_billing/');
  url.searchParams.set('act', adAccountExternalId);
  return url.href;
}

/**
 * Opens the window and calls `onReturn` once, when it closes or the person comes back. Returns how to
 * stop waiting; null when nothing could be opened.
 */
export function openPaymentWindow(
  sdk: FacebookSdk | null,
  adAccountExternalId: string,
  onReturn: () => void,
): (() => void) | null {
  const url = billingPageUrl(adAccountExternalId);
  if (url === null) return null;
  let waiting = true;
  const finish = () => {
    if (!waiting) return;
    stop();
    onReturn();
  };
  const stop = () => {
    waiting = false;
    window.removeEventListener('focus', finish);
  };
  if (sdk !== null) {
    try {
      sdk.ui({ method: 'ads_payment', account_id: adAccountExternalId, display: 'popup' }, finish);
      return stop;
    } catch {
      // The SDK refused: the billing page does the same job.
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
  window.addEventListener('focus', finish);
  return stop;
}
