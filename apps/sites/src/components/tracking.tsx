'use client';
/**
 * Meta Pixel and GA4 of the site (snapshot `site.tracking`). The IDs were checked against their formats when published
 * (digits only; `G-` and capitals and digits), and the scripts load only from Meta's and Google's own addresses. Page
 * views are counted on every page; a form sent counts as a lead (`sections/contact-form.tsx`).
 */
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

const META_PIXEL_ID = /^\d{5,20}$/;
const GA4_ID = /^G-[A-Z0-9]{4,20}$/;

interface FbqStub {
  (...args: unknown[]): void;
  queue: unknown[][];
  loaded: boolean;
  version: string;
  push: FbqStub;
  callMethod?: (...args: unknown[]) => void;
}

function addScript(src: string): void {
  if (document.querySelector(`script[src="${src}"]`) !== null) return;
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  document.head.appendChild(script);
}

function setUpMetaPixel(id: string): void {
  if (window.fbq === undefined) {
    const stub = function (...args: unknown[]) {
      if (stub.callMethod === undefined) stub.queue.push(args);
      else stub.callMethod(...args);
    } as FbqStub;
    stub.queue = [];
    stub.loaded = true;
    stub.version = '2.0';
    stub.push = stub;
    window.fbq = stub;
    addScript('https://connect.facebook.net/en_US/fbevents.js');
    window.fbq('init', id);
  }
}

function setUpGa4(id: string): void {
  const host = window as unknown as { dataLayer?: unknown[] };
  if (window.gtag === undefined) {
    host.dataLayer = host.dataLayer ?? [];
    window.gtag = function () {
      // gtag.js expects the arguments object itself, exactly as Google's own snippet pushes it.
      // eslint-disable-next-line prefer-rest-params
      host.dataLayer?.push(arguments);
    };
    addScript(`https://www.googletagmanager.com/gtag/js?id=${id}`);
    window.gtag('js', new Date());
    // Page views are sent below on every page, including the first.
    window.gtag('config', id, { send_page_view: false });
  }
}

export function Tracking({
  metaPixelId,
  ga4Id,
}: {
  metaPixelId: string | null;
  ga4Id: string | null;
}) {
  const pathname = usePathname();
  useEffect(() => {
    if (metaPixelId !== null && META_PIXEL_ID.test(metaPixelId)) {
      setUpMetaPixel(metaPixelId);
      window.fbq?.('track', 'PageView');
    }
    if (ga4Id !== null && GA4_ID.test(ga4Id)) {
      setUpGa4(ga4Id);
      window.gtag?.('event', 'page_view', {
        page_location: window.location.href,
        page_title: document.title,
      });
    }
  }, [metaPixelId, ga4Id, pathname]);
  return null;
}
