import type { SignedDownload } from '@marketing-os/contracts';

/** Starts the browser download of a short-lived signed link. */
export function openDownload(link: SignedDownload): void {
  const anchor = document.createElement('a');
  anchor.href = link.url;
  anchor.download = link.fileName;
  anchor.rel = 'noopener noreferrer';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
