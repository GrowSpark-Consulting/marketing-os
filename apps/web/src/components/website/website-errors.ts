import { WEBSITE_EDIT_CONFLICT_REASONS } from '@marketing-os/contracts';
import { ApiRequestError, describeError } from '@/lib/api/errors';

const reasonOf = (error: unknown): string | undefined => {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('reason' in details)) return undefined;
  return typeof details.reason === 'string' ? details.reason : undefined;
};

/** Somebody else saved the site since it was loaded: load it again. */
export const isDraftChanged = (error: unknown) => reasonOf(error) === 'draft_changed';

/** The website routes word their 409s for people ("Another page of this site has this path."), so show them. */
export function websiteErrorText(error: unknown): string {
  const reason = reasonOf(error);
  if (
    error instanceof ApiRequestError &&
    reason !== undefined &&
    (WEBSITE_EDIT_CONFLICT_REASONS as readonly string[]).includes(reason)
  ) {
    return error.message;
  }
  return describeError(error);
}
