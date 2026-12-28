/**
 * From the Meta connector's errors to our API errors (D23): 409 with META_CONFLICT_REASONS, 503 with
 * META_UNAVAILABLE_REASONS (+ `retryAfterSeconds`, which the API sends as Retry-After). Meta's own
 * text never reaches the client.
 */
import { ConflictError, ServiceUnavailableError, type AppError } from '@marketing-os/core';
import { MetaApiError } from '@marketing-os/connector-meta';

export function metaNotConfigured(): AppError {
  return new ServiceUnavailableError('Facebook connection is not set up on this server yet.', {
    details: { reason: 'meta_not_configured' },
  });
}

export function connectionNotActive(): AppError {
  return new ConflictError('Connect Facebook first.', {
    details: { reason: 'connection_not_active' },
  });
}

/** Errors other than these (outage, rate limit) after the code exchange. */
export function metaOutage(error: MetaApiError): AppError | null {
  if (error.kind === 'rate_limited') {
    const retry = error.info.retryAfterSeconds;
    return new ServiceUnavailableError('Facebook asked us to slow down. Try again shortly.', {
      details: {
        reason: 'meta_rate_limited',
        ...(retry === null ? {} : { retryAfterSeconds: Math.max(1, Math.ceil(retry)) }),
      },
      cause: error,
    });
  }
  if (error.kind === 'unavailable') {
    return new ServiceUnavailableError('Facebook did not answer. Try again shortly.', {
      details: { reason: 'meta_unavailable' },
      cause: error,
    });
  }
  return null;
}

/** The code exchange: anything but an outage means Meta refused the code (expired or used). */
export function codeExchangeError(error: unknown): unknown {
  if (!(error instanceof MetaApiError)) return error;
  return (
    metaOutage(error) ??
    new ConflictError('Facebook did not accept the sign-in. Start again.', {
      details: { reason: 'meta_code_rejected' },
      cause: error,
    })
  );
}

/** Meta's errors on a call for an ad account, in our words (never Meta's text). */
export function metaCallError(error: unknown): unknown {
  if (!(error instanceof MetaApiError)) return error;
  const outage = metaOutage(error);
  if (outage !== null) return outage;
  if (error.kind === 'permission_missing') {
    return new ConflictError(
      'Facebook refused: Marketing OS is missing a permission on this ad account. Reconnect Facebook, then try again.',
      {
        details: { reason: 'meta_permission_missing', missingPermissions: ['ads_management'] },
        cause: error,
      },
    );
  }
  return new ServiceUnavailableError('Facebook did not answer as expected. Try again shortly.', {
    details: { reason: 'meta_unavailable' },
    cause: error,
  });
}

/** Day 22: the Page sends its leads to another deployment that shares our Meta app. */
export const pageLinkedElsewhere = () =>
  new ConflictError(
    'This Facebook Page already sends its leads to another Marketing OS workspace. Turn leads off for this Page there first.',
    { details: { reason: 'page_already_linked_elsewhere' } },
  );
