/**
 * Does the landing page open? (Week 3 plan day 18; D28.) The address was typed by a person, so it is only
 * ever opened with the safe fetcher of day 9 (packages/core/fetch): public addresses only, also after a
 * redirect, 10 seconds, 2 MB, no cookies. Only whether it opened is kept, never anything from the page.
 */
import { SafeFetchError, type SafeFetcher } from '@marketing-os/core/fetch';
import { z } from 'zod';

export const LANDING_PAGE_RESULTS = [
  'ok',
  /** It answered, but not to us (a login or a guard against robots): a person has to look. */
  'not_shown_to_us',
  /** 404 or 410. */
  'not_found',
  /** Another error of the website. */
  'error',
  /** No such website, no connection, or no answer in time. */
  'unreachable',
  /** The name leads to a private network, or an odd port. */
  'not_public',
  /** It keeps sending visitors on. */
  'redirects',
  /** We could not look now (this server opens no pages). */
  'not_checked',
] as const;

export const landingPageCheckSchema = z.object({
  /** The address that was opened: a changed address needs a new check. */
  url: z.string(),
  result: z.enum(LANDING_PAGE_RESULTS),
  checkedAt: z.iso.datetime({ offset: false }),
});
export type LandingPageCheck = z.infer<typeof landingPageCheckSchema>;

function resultOf(error: SafeFetchError): LandingPageCheck['result'] {
  switch (error.reason) {
    case 'http_error': {
      const { status } = error;
      if (status === 404 || status === 410) return 'not_found';
      return status === 401 || status === 403 || status === 429 ? 'not_shown_to_us' : 'error';
    }
    // Bigger than we read: it opened.
    case 'too_large':
      return 'ok';
    case 'too_many_redirects':
      return 'redirects';
    case 'address_refused':
    case 'invalid_url':
      return 'not_public';
    case 'timeout':
    case 'unreachable':
      return 'unreachable';
  }
}

export async function openLandingPage(
  fetcher: Pick<SafeFetcher, 'fetch'> | null,
  url: string,
  now: Date,
): Promise<LandingPageCheck> {
  const checkedAt = now.toISOString();
  if (fetcher === null) return { url, result: 'not_checked', checkedAt };
  try {
    await fetcher.fetch(url);
    return { url, result: 'ok', checkedAt };
  } catch (error) {
    if (!(error instanceof SafeFetchError)) throw error;
    return { url, result: resultOf(error), checkedAt };
  }
}
