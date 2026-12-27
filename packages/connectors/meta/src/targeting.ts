/**
 * Targeting for the campaign wizard (Week 3 plan day 17; D26): search, look-up by ID, saved
 * audiences, minimum budgets and the audience estimate. Only reads; nothing here changes anything on
 * Meta. Checked in Meta's docs on 27 Dec 2026 (Marketing API v27.0): "Targeting Search" (`/search` with
 * type `adgeolocation`, `adgeolocationmeta`, `adinterest`, `adinterestvalid`), "Basic Targeting",
 * and the ad account's `minimum_budgets`, `saved_audiences` and `reachestimate` edges.
 *
 * Every call runs in the ad account's line of the limiter (one at a time per ad account, D23 day 15),
 * also `/search`, which is not under `act_{id}/`.
 */
import { z } from 'zod';
import type { MetaClient } from './client.js';

/** Results asked for per search (Meta's default is 8 for places). */
export const TARGETING_SEARCH_LIMIT = 25;

const idString = z
  .union([z.string().regex(/^\d{1,32}$/), z.number().int().nonnegative()])
  .transform(String);
const keyString = z.union([z.string(), z.number()]).transform(String);
const text = z.string().nullish().catch(null);

export type LocationType = 'country' | 'region' | 'city' | 'zip';
const LOCATION_TYPES: readonly LocationType[] = ['country', 'region', 'city', 'zip'];

export interface MetaLocation {
  type: LocationType;
  key: string;
  name: string;
  region: string | null;
  countryCode: string | null;
  countryName: string | null;
}

const locationNode = z.object({
  key: keyString,
  name: z.string(),
  type: z.string(),
  country_code: text,
  country_name: text,
  region: text,
});

function toLocation(node: unknown): MetaLocation | null {
  const parsed = locationNode.safeParse(node);
  if (!parsed.success) return null;
  const type = LOCATION_TYPES.find((t) => t === parsed.data.type);
  if (type === undefined) return null;
  return {
    type,
    key: parsed.data.key,
    name: parsed.data.name,
    region: type === 'region' ? null : (parsed.data.region ?? null),
    countryCode: parsed.data.country_code ?? (type === 'country' ? parsed.data.key : null),
    countryName: parsed.data.country_name ?? null,
  };
}

const listBody = z.object({ data: z.array(z.unknown()) });
const itemsOf = (body: unknown): unknown[] => {
  const parsed = listBody.safeParse(body);
  return parsed.success ? parsed.data.data : [];
};
const present = <T>(items: (T | null)[]): T[] => items.filter((item): item is T => item !== null);

/** `GET /search?type=adgeolocation`: places by name. Kinds we do not use are dropped. */
export async function searchLocations(
  client: MetaClient,
  token: string,
  adAccountId: string,
  query: { q: string; types: readonly LocationType[]; countryCode?: string | undefined },
): Promise<MetaLocation[]> {
  const body = await client.get(
    token,
    'search',
    {
      type: 'adgeolocation',
      q: query.q,
      location_types: JSON.stringify(query.types),
      country_code: query.countryCode,
      limit: TARGETING_SEARCH_LIMIT,
    },
    { adAccountId },
  );
  return present(itemsOf(body).map(toLocation));
}

const META_PLURAL: Readonly<Record<LocationType, string>> = {
  country: 'countries',
  region: 'regions',
  city: 'cities',
  zip: 'zips',
};

/** `GET /search?type=adgeolocationmeta`: the places with these keys (unknown keys are left out). */
export async function readLocations(
  client: MetaClient,
  token: string,
  adAccountId: string,
  wanted: readonly { type: LocationType; key: string }[],
): Promise<MetaLocation[]> {
  if (wanted.length === 0) return [];
  const params: Record<string, string> = { type: 'adgeolocationmeta' };
  for (const type of LOCATION_TYPES) {
    const keys = wanted.filter((w) => w.type === type).map((w) => w.key);
    // Meta's examples: numbers for regions and cities, text for countries and postcodes.
    const numeric = type === 'region' || type === 'city';
    if (keys.length > 0) {
      params[META_PLURAL[type]] = JSON.stringify(numeric ? keys.map(Number) : keys);
    }
  }
  const body = await client.get(token, 'search', params, { adAccountId });
  const groups = z.object({ data: z.record(z.string(), z.unknown()) }).safeParse(body);
  if (!groups.success) return [];
  const found: MetaLocation[] = [];
  for (const type of LOCATION_TYPES) {
    // An empty group may come as [] instead of {}.
    const group = z.record(z.string(), z.unknown()).safeParse(groups.data.data[META_PLURAL[type]]);
    if (!group.success) continue;
    for (const [key, node] of Object.entries(group.data)) {
      if (typeof node !== 'object' || node === null) continue;
      const location = toLocation({ key, type, ...node });
      if (location !== null && location.type === type) found.push({ ...location, key });
    }
  }
  return found;
}

export interface MetaInterest {
  id: string;
  name: string;
  path: string[];
}

const interestNode = z.object({
  id: idString,
  name: z.string(),
  path: z.array(z.string()).nullish().catch(null),
});

/** `GET /search?type=adinterest`: interests by name. */
export async function searchInterests(
  client: MetaClient,
  token: string,
  adAccountId: string,
  q: string,
): Promise<MetaInterest[]> {
  const body = await client.get(
    token,
    'search',
    { type: 'adinterest', q, limit: TARGETING_SEARCH_LIMIT },
    { adAccountId },
  );
  return present(
    itemsOf(body).map((node) => {
      const parsed = interestNode.safeParse(node);
      return parsed.success
        ? { id: parsed.data.id, name: parsed.data.name, path: parsed.data.path ?? [] }
        : null;
    }),
  );
}

/** `GET /search?type=adinterestvalid`: which of these interest IDs exist, with their names. */
export async function readInterests(
  client: MetaClient,
  token: string,
  adAccountId: string,
  ids: readonly string[],
): Promise<{ id: string; name: string }[]> {
  if (ids.length === 0) return [];
  const body = await client.get(
    token,
    'search',
    { type: 'adinterestvalid', interest_fbid_list: JSON.stringify(ids) },
    { adAccountId },
  );
  return present(
    itemsOf(body).map((node) => {
      const parsed = z
        .object({ id: idString, name: z.string(), valid: z.boolean() })
        .safeParse(node);
      return parsed.success && parsed.data.valid
        ? { id: parsed.data.id, name: parsed.data.name }
        : null;
    }),
  );
}

export interface MetaSavedAudience {
  id: string;
  name: string;
  lowerBound: number | null;
  upperBound: number | null;
}

/** Meta gives -1 for "not known". */
const count = z
  .number()
  .int()
  .nullish()
  .catch(null)
  .transform((value) => (value === null || value === undefined || value < 0 ? null : value));

/** `GET act_{id}/saved_audiences`: the audiences saved in Ads Manager. */
export async function readSavedAudiences(
  client: MetaClient,
  token: string,
  adAccountId: string,
): Promise<MetaSavedAudience[]> {
  const items = await client.getAll(token, `act_${adAccountId}/saved_audiences`, {
    fields: 'id,name,approximate_count_lower_bound,approximate_count_upper_bound',
    limit: 100,
  });
  return present(
    items.map((node) => {
      const parsed = z
        .object({
          id: idString,
          name: z.string(),
          approximate_count_lower_bound: count,
          approximate_count_upper_bound: count,
        })
        .safeParse(node);
      return parsed.success
        ? {
            id: parsed.data.id,
            name: parsed.data.name,
            lowerBound: parsed.data.approximate_count_lower_bound,
            upperBound: parsed.data.approximate_count_upper_bound,
          }
        : null;
    }),
  );
}

/** Meta's lowest daily budgets for an ad set, in minor units of `currency`. */
export interface MinimumBudget {
  currency: string;
  /** Optimised for impressions: the lowest of all. */
  impressionsMinor: number;
  /** Optimised for "high frequency actions like clicks and likes". */
  highFrequencyMinor: number;
}

/** `GET act_{id}/minimum_budgets`: the entry for `currency`; null when Meta gives none. */
export async function readMinimumBudget(
  client: MetaClient,
  token: string,
  adAccountId: string,
  currency: string,
): Promise<MinimumBudget | null> {
  const items = await client.getAll(token, `act_${adAccountId}/minimum_budgets`, { limit: 200 });
  for (const node of items) {
    const parsed = z
      .object({
        currency: z.string(),
        min_daily_budget_imp: z.coerce.number().int().nonnegative(),
        min_daily_budget_high_freq: z.coerce.number().int().nonnegative(),
      })
      .safeParse(node);
    if (parsed.success && parsed.data.currency === currency) {
      return {
        currency,
        impressionsMinor: parsed.data.min_daily_budget_imp,
        highFrequencyMinor: parsed.data.min_daily_budget_high_freq,
      };
    }
  }
  return null;
}

// ---- The targeting spec and the estimate ---------------------------------------------------------------

export interface TargetingInput {
  locations: readonly {
    type: LocationType | 'business_address';
    key: string | null;
    name: string;
    countryCode: string | null;
    radiusKm: number | null;
  }[];
  ageMin: number;
  ageMax: number;
  gender: 'all' | 'female' | 'male';
  interests: readonly { id: string; name: string }[];
  /** Null: automatic placements (Meta chooses). */
  platforms: readonly ('facebook' | 'instagram')[] | null;
}

/**
 * Meta's targeting spec ("Basic Targeting"): `geo_locations`, ages, `genders` (1 male, 2 female; left
 * out for all), interests in `flexible_spec`, and `publisher_platforms` for manual placements. Not for a
 * saved audience: that one brings its own spec.
 */
export function targetingSpecOf(input: TargetingInput): Record<string, unknown> {
  const of = (type: LocationType | 'business_address') =>
    input.locations.filter((l) => l.type === type);
  const radius = (km: number | null) =>
    km === null ? {} : { radius: km, distance_unit: 'kilometer' };
  const geo: Record<string, unknown> = {};
  const countries = of('country').map((l) => l.key);
  if (countries.length > 0) geo['countries'] = countries;
  const regions = of('region').map((l) => ({ key: l.key }));
  if (regions.length > 0) geo['regions'] = regions;
  const cities = of('city').map((l) => ({ key: l.key, ...radius(l.radiusKm) }));
  if (cities.length > 0) geo['cities'] = cities;
  const zips = of('zip').map((l) => ({ key: l.key }));
  if (zips.length > 0) geo['zips'] = zips;
  const addresses = of('business_address').map((l) => ({
    address_string: l.name,
    ...(l.countryCode === null ? {} : { country: l.countryCode }),
    ...radius(l.radiusKm),
  }));
  if (addresses.length > 0) geo['custom_locations'] = addresses;
  return {
    geo_locations: geo,
    age_min: input.ageMin,
    age_max: input.ageMax,
    ...(input.gender === 'all' ? {} : { genders: [input.gender === 'male' ? 1 : 2] }),
    ...(input.interests.length === 0
      ? {}
      : {
          flexible_spec: [{ interests: input.interests.map(({ id, name }) => ({ id, name })) }],
        }),
    ...(input.platforms === null ? {} : { publisher_platforms: [...input.platforms] }),
  };
}

export interface ReachEstimate {
  lowerBound: number;
  upperBound: number;
}

/** `GET act_{id}/reachestimate`: null when Meta has no number (not ready, or it hides a small one). */
export async function readReachEstimate(
  client: MetaClient,
  token: string,
  adAccountId: string,
  spec: Record<string, unknown>,
): Promise<ReachEstimate | null> {
  const body = await client.get(token, `act_${adAccountId}/reachestimate`, {
    targeting_spec: JSON.stringify(spec),
  });
  // "A single AdAccountReachEstimate node" in `data`: read as the node itself, or a list of one.
  const node = z.object({
    estimate_ready: z.boolean().optional(),
    users_lower_bound: count,
    users_upper_bound: count,
  });
  const parsed = z
    .object({ data: z.union([node, z.tuple([node]).transform(([only]) => only)]) })
    .safeParse(body);
  if (!parsed.success || parsed.data.data.estimate_ready === false) return null;
  const { users_lower_bound: lower, users_upper_bound: upper } = parsed.data.data;
  return lower === null || upper === null ? null : { lowerBound: lower, upperBound: upper };
}
