/**
 * Meta Connect routes (contracts shared/connections.ts; D23) and the monthly spend limit of an ad
 * account (shared/ad-spend.ts; D27).
 */
import {
  adSpendLimitSchema,
  apiErrorSchema,
  connectedAssetsSchema,
  metaConnectionSchema,
  metaDataDeletionStatusSchema,
  metaDefaultsSchema,
  pageAssetSchema,
  refreshConnectedAssetsResponseSchema,
  REQUEST_ID_HEADER,
  startMetaConnectionResponseSchema,
  type CompleteMetaConnectionRequest,
  type ConnectedAssets,
  type MetaConnection,
  type MetaDataDeletionStatus,
  type MetaDefaults,
  type StartMetaConnectionResponse,
  type UpdateAdSpendLimitRequest,
  type UpdateAssetSelectionRequest,
  type UpdateMetaDefaultsRequest,
} from '@marketing-os/contracts';
import { waitForMocks } from '@/mocks/ready';
import { API_BASE_URL, apiRequest, codeForStatus, type GetToken } from './client';
import { ApiRequestError } from './errors';

const metaBase = (businessId: string) =>
  `/businesses/${encodeURIComponent(businessId)}/connections/meta`;

export function createConnectionsEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    getMetaConnection: (businessId: string, signal?: AbortSignal): Promise<MetaConnection> =>
      apiRequest(getToken, {
        method: 'GET',
        path: metaBase(businessId),
        schema: metaConnectionSchema,
        ...withSignal(signal),
      }),

    startMetaConnection: (
      businessId: string,
      signal?: AbortSignal,
    ): Promise<StartMetaConnectionResponse> =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${metaBase(businessId)}/start`,
        body: {},
        schema: startMetaConnectionResponseSchema,
        ...withSignal(signal),
      }),

    completeMetaConnection: (
      businessId: string,
      body: CompleteMetaConnectionRequest,
      signal?: AbortSignal,
    ): Promise<MetaConnection> =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${metaBase(businessId)}/complete`,
        body,
        schema: metaConnectionSchema,
        ...withSignal(signal),
      }),

    disconnectMetaConnection: (businessId: string, signal?: AbortSignal): Promise<MetaConnection> =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: metaBase(businessId),
        schema: metaConnectionSchema,
        ...withSignal(signal),
      }),

    getMetaAssets: (businessId: string, signal?: AbortSignal): Promise<ConnectedAssets> =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${metaBase(businessId)}/assets`,
        schema: connectedAssetsSchema,
        ...withSignal(signal),
      }),

    updateMetaAssetSelection: (
      businessId: string,
      body: UpdateAssetSelectionRequest,
      signal?: AbortSignal,
    ): Promise<ConnectedAssets> =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${metaBase(businessId)}/assets/selection`,
        body,
        schema: connectedAssetsSchema,
        ...withSignal(signal),
      }),

    refreshMetaAssets: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${metaBase(businessId)}/assets/refresh`,
        schema: refreshConnectedAssetsResponseSchema,
        ...withSignal(signal),
      }),

    getMetaDefaults: (businessId: string, signal?: AbortSignal): Promise<MetaDefaults> =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${metaBase(businessId)}/defaults`,
        schema: metaDefaultsSchema,
        ...withSignal(signal),
      }),

    updateMetaDefaults: (
      businessId: string,
      body: UpdateMetaDefaultsRequest,
      signal?: AbortSignal,
    ): Promise<MetaDefaults> =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${metaBase(businessId)}/defaults`,
        body,
        schema: metaDefaultsSchema,
        ...withSignal(signal),
      }),

    /** Turns a selected Page's leads on or off (day 16; Owner, Admin). Answers with the Page. */
    setLeadWebhook: (businessId: string, pageId: string, on: boolean) => {
      const path = `${metaBase(businessId)}/pages/${encodeURIComponent(pageId)}/lead-webhook`;
      return on
        ? apiRequest(getToken, { method: 'POST', path, body: {}, schema: pageAssetSchema })
        : apiRequest(getToken, { method: 'DELETE', path, schema: pageAssetSchema });
    },

    /** Any member may read it; `adAccountId` is our asset ID. */
    getSpendLimit: (businessId: string, adAccountId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${metaBase(businessId)}/ad-accounts/${encodeURIComponent(adAccountId)}/spend-limit`,
        schema: adSpendLimitSchema,
        ...withSignal(signal),
      }),

    /** Owner and Admin, in the ad account's currency. */
    setSpendLimit: (businessId: string, adAccountId: string, body: UpdateAdSpendLimitRequest) =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${metaBase(businessId)}/ad-accounts/${encodeURIComponent(adAccountId)}/spend-limit`,
        body,
        schema: adSpendLimitSchema,
      }),
  };
}

/** Public endpoint for Meta's data-deletion status page (no sign-in). */
export async function getMetaDataDeletionStatus(
  confirmationCode: string,
  signal?: AbortSignal,
): Promise<MetaDataDeletionStatus> {
  await waitForMocks();
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE_URL}/api/v1/connections/meta/data-deletion/${encodeURIComponent(confirmationCode)}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      },
    );
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'The API could not be reached.',
      requestId: null,
    });
  }
  const requestId = res.headers.get(REQUEST_ID_HEADER);
  const raw: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsedErr = apiErrorSchema.safeParse(raw);
    if (parsedErr.success) {
      throw new ApiRequestError({
        status: res.status,
        code: parsedErr.data.error.code,
        message: parsedErr.data.error.message,
        details: parsedErr.data.error.details,
        requestId: parsedErr.data.error.requestId,
      });
    }
    throw new ApiRequestError({
      status: res.status,
      code: codeForStatus(res.status),
      message: 'Could not load data deletion status.',
      requestId,
    });
  }
  const parsed = metaDataDeletionStatusSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiRequestError({
      status: res.status,
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      requestId,
    });
  }
  return parsed.data;
}
