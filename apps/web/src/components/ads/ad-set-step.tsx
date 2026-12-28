'use client';

import {
  CAMPAIGN_DRAFT_LIMITS,
  type AudienceSuggestions as Suggestions,
  type DraftLocation,
  type PLACEMENT_PLATFORMS,
} from '@marketing-os/contracts';
import { useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox, ChoiceFieldset, RadioGroup } from '@/components/ui/choice';
import { DismissIcon } from '@/components/ui/icons';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { AudienceEstimate } from './audience-estimate';
import { AudienceSuggestions } from './audience-suggestions';
import {
  GENDER_LABELS,
  NO_OWN_AUDIENCE,
  SPEND_LIMIT_ID,
  adSetView,
  locationDetails,
  locationId,
} from './campaign-model';
import { warningOr } from './field-warning';
import { SpendLimitCard } from './spend-limit-card';
import type { SaveNow, StepProps } from './step-props';
import { TargetingSearch } from './targeting-search';

const LIMITS = CAMPAIGN_DRAFT_LIMITS;
const AGES = Array.from(
  { length: LIMITS.ageMax - LIMITS.ageMin + 1 },
  (_, index) => LIMITS.ageMin + index,
);
const PLATFORM_LABELS: Readonly<Record<(typeof PLACEMENT_PLATFORMS)[number], string>> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
};
/** Where "around our address" starts; the person changes it. */
const START_RADIUS_KM = 10;

export type AdSetStepProps = StepProps<'ad_set'> & {
  suggestions: Suggestions | null;
  onSuggestions: (suggestions: Suggestions) => void;
  onSaveNow: SaveNow<'ad_set'>;
  onRefresh: () => Promise<void>;
};

/** Step 2: who sees the ad, where, for how much and when. */
export function AdSetStep(props: AdSetStepProps) {
  const { draft, readOnly, saving } = props;
  const { business } = useBusiness();
  /** An accepted suggestion starts the audience card afresh. */
  const [accepted, setAccepted] = useState(0);
  return (
    <>
      {!readOnly && (
        <AudienceSuggestions
          draftId={draft.id}
          answer={props.suggestions}
          onAnswer={props.onSuggestions}
          saving={saving}
          onUse={async (apply) => {
            const saved = await props.onSaveNow(apply);
            if (saved) setAccepted((count) => count + 1);
            return saved;
          }}
        />
      )}
      <AudienceCard key={accepted} {...props} />
      <PlacementsCard {...props} />
      <BudgetCard {...props} />
      {draft.adAccount.assetId !== null && (
        <SpendLimitCard
          id={SPEND_LIMIT_ID}
          businessId={business.id}
          adAccountId={draft.adAccount.assetId}
          // The budget is checked against the new limit.
          onSaved={props.onRefresh}
        />
      )}
    </>
  );
}

function AudienceCard({ draft, edits, onEdit, problems, readOnly }: StepProps<'ad_set'>) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const view = adSetView(draft, edits);
  const rules = draft.targetingRules;
  const [choosingSaved, setChoosingSaved] = useState(false);
  const usesSaved = view.savedAudience !== null || choosingSaved;
  const allAges = view.ageMin === LIMITS.ageMin && view.ageMax === LIMITS.ageMax;
  const audienceChanged = ['locations', 'interests', 'savedAudience', 'ageMin', 'ageMax', 'gender'];

  return (
    <Card className="flex flex-col gap-5">
      <CardHeader className="mb-0" title="Audience" description="Who should see the ad?" />
      {(rules.ageLocked || !rules.interestsAllowed) && (
        <p className="rounded-md bg-brand-tint p-3 text-body text-brand-fg">
          Because of your answer about special ad categories, Facebook does not allow choosing by
          age, gender, interests or postcode.
        </p>
      )}
      {(rules.savedAudiencesAllowed || view.savedAudience !== null) && (
        <RadioGroup
          legend="How do you want to choose?"
          value={usesSaved ? 'saved' : 'own'}
          options={[
            { value: 'own', label: 'Places, ages and interests' },
            {
              value: 'saved',
              label: 'An audience saved in Ads Manager',
              disabled: !rules.savedAudiencesAllowed,
            },
          ]}
          onChange={(value) => {
            setChoosingSaved(value === 'saved');
            if (value === 'own') onEdit({ savedAudience: null });
          }}
        />
      )}

      {usesSaved ? (
        <SavedAudienceSelect
          draftId={draft.id}
          value={view.savedAudience}
          error={
            problems.savedAudience ??
            problems['savedAudience.id'] ??
            // Nothing chosen: the server asks for a location then.
            (problems.locations === undefined ? undefined : 'Choose an audience.')
          }
          readOnly={readOnly}
          onChange={(savedAudience) => {
            // A saved audience has its own places and people: the API refuses both at once.
            onEdit(
              savedAudience === null ? { savedAudience } : { ...NO_OWN_AUDIENCE, savedAudience },
            );
          }}
        />
      ) : (
        <>
          <Locations
            locations={view.locations}
            problems={problems}
            full={view.locations.length >= LIMITS.locationsMax}
            search={async (q, signal) =>
              (await api.searchLocations(business.id, draft.id, q, signal)).data
                .filter((place) => rules.zipsAllowed || place.type !== 'zip')
                .map((place) => ({
                  id: locationId(place),
                  label: place.name,
                  details: locationDetails(place),
                  value: {
                    type: place.type,
                    key: place.key,
                    name: place.name,
                    region: place.region,
                    countryCode: place.countryCode,
                    radiusKm: place.type === 'city' ? rules.minRadiusKm : null,
                  },
                }))
            }
            startRadiusKm={rules.minRadiusKm ?? START_RADIUS_KM}
            onChange={(locations) => {
              onEdit({ locations });
            }}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Youngest age"
              value={view.ageMin}
              // Locked by Facebook's rules, unless it still has to be put back to all ages.
              disabled={rules.ageLocked && allAges}
              error={problems.ageMin}
              onChange={(event) => {
                onEdit({ ageMin: Number(event.target.value) });
              }}
            >
              {AGES.map((age) => (
                <option key={age}>{age}</option>
              ))}
            </Select>
            <Select
              label="Oldest age"
              value={view.ageMax}
              disabled={rules.ageLocked && allAges}
              error={problems.ageMax}
              onChange={(event) => {
                onEdit({ ageMax: Number(event.target.value) });
              }}
            >
              {AGES.map((age) => (
                <option key={age} value={age}>
                  {age === LIMITS.ageMax ? `${String(age)} and older` : age}
                </option>
              ))}
            </Select>
            <Select
              label="Gender"
              value={view.gender}
              disabled={rules.genderLocked && view.gender === 'all'}
              error={problems.gender}
              onChange={(event) => {
                const gender = event.target.value;
                if (gender === 'all' || gender === 'female' || gender === 'male') {
                  onEdit({ gender });
                }
              }}
            >
              {Object.entries(GENDER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          {(rules.interestsAllowed || view.interests.length > 0) && (
            <div className="flex flex-col gap-2">
              {rules.interestsAllowed && (
                <TargetingSearch
                  label="Interests (optional)"
                  hint="People interested in any of these. Leave empty to reach everyone in the places above."
                  placeholder="Search, for example yoga"
                  disabled={view.interests.length >= LIMITS.interestsMax}
                  search={async (q, signal) =>
                    (await api.searchInterests(business.id, draft.id, q, signal)).data.map(
                      (interest) => ({
                        id: interest.id,
                        label: interest.name,
                        details: interest.path.join(' › '),
                        value: { id: interest.id, name: interest.name },
                      }),
                    )
                  }
                  onPick={(interest) => {
                    if (!view.interests.some(({ id }) => id === interest.id)) {
                      onEdit({ interests: [...view.interests, interest] });
                    }
                  }}
                />
              )}
              <ul aria-label="Chosen interests" className="flex flex-wrap gap-2">
                {view.interests.map((interest, index) => (
                  <li key={interest.id} className="flex flex-col">
                    <span className="inline-flex items-center gap-1 rounded-full border border-stroke-strong py-0.5 pr-1 pl-3 text-body">
                      {interest.name}
                      <button
                        type="button"
                        aria-label={`Remove ${interest.name}`}
                        className="rounded-full p-1 hover:bg-surface-hover disabled:hidden"
                        onClick={() => {
                          onEdit({
                            interests: view.interests.filter(({ id }) => id !== interest.id),
                          });
                        }}
                      >
                        <DismissIcon className="size-4" />
                      </button>
                    </span>
                    <ProblemText text={problems[`interests.${String(index)}.id`]} />
                  </li>
                ))}
              </ul>
              <ProblemText text={problems.interests} />
            </div>
          )}
        </>
      )}
      {/* Viewers may not ask for it (drafts.write). */}
      {!readOnly && (
        <AudienceEstimate draft={draft} changed={audienceChanged.some((field) => field in edits)} />
      )}
    </Card>
  );
}

function ProblemText({ text }: { text: string | undefined }) {
  return text === undefined ? null : (
    <p role="alert" className="text-caption text-danger">
      {text}
    </p>
  );
}

function SavedAudienceSelect({
  draftId,
  value,
  error,
  readOnly,
  onChange,
}: {
  draftId: string;
  value: { id: string; name: string } | null;
  error: string | undefined;
  readOnly: boolean;
  onChange: (audience: { id: string; name: string } | null) => void;
}) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const { state, reload } = useApiData(readOnly ? null : `audiences:${draftId}`, (signal) =>
    api.listSavedAudiences(business.id, draftId, signal),
  );
  if (state.status === 'error') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-danger-fg">
        {describeError(state.error)}
        <Button size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  const audiences = state.status === 'success' ? state.data.data : [];
  // The saved choice stays visible while the list loads, or when it is gone from the ad account.
  const listed = value === null || audiences.some(({ id }) => id === value.id);
  return (
    <Select
      label="Saved audience"
      placeholder={
        state.status === 'loading' && !readOnly
          ? 'Loading…'
          : audiences.length === 0
            ? 'No saved audiences in this ad account'
            : 'Choose an audience'
      }
      value={value?.id ?? ''}
      error={error}
      onChange={(event) => {
        const found = audiences.find(({ id }) => id === event.target.value);
        onChange(found === undefined ? null : { id: found.id, name: found.name });
      }}
    >
      {!listed && <option value={value.id}>{value.name}</option>}
      {audiences.map((audience) => (
        <option key={audience.id} value={audience.id}>
          {audience.name}
        </option>
      ))}
    </Select>
  );
}

function Locations({
  locations,
  problems,
  full,
  search,
  startRadiusKm,
  onChange,
}: {
  locations: readonly DraftLocation[];
  problems: StepProps<'ad_set'>['problems'];
  full: boolean;
  search: Parameters<typeof TargetingSearch<DraftLocation>>[0]['search'];
  startRadiusKm: number;
  onChange: (locations: DraftLocation[]) => void;
}) {
  const add = (location: DraftLocation) => {
    if (!locations.some((other) => locationId(other) === locationId(location))) {
      onChange([...locations, location]);
    }
  };
  const hasAddress = locations.some(({ type }) => type === 'business_address');
  return (
    <div className="flex flex-col gap-3">
      <TargetingSearch
        label="Places"
        hint="Search a country, state, city or postcode, then pick it from the list."
        placeholder="Search, for example Chennai"
        error={problems.locations}
        disabled={full}
        search={search}
        onPick={add}
      />
      {!hasAddress && (
        <Button
          size="sm"
          className="self-start"
          disabled={full}
          onClick={() => {
            add({
              type: 'business_address',
              key: null,
              name: 'Around your address',
              region: null,
              countryCode: null,
              radiusKm: startRadiusKm,
            });
          }}
        >
          Add the area around your address
        </Button>
      )}
      {locations.length > 0 && (
        <ul aria-label="Chosen places" className="flex flex-col divide-y divide-stroke">
          {locations.map((location, index) => {
            const path = `locations.${String(index)}`;
            const hasRadius = location.type === 'city' || location.type === 'business_address';
            const name = location.name === '' ? 'Your address' : location.name;
            return (
              <li key={locationId(location)} className="flex flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="min-w-0 flex-1 basis-40 text-body text-fg">
                    {name}
                    <span className="block text-caption text-fg-subtle">
                      {locationDetails(location)}
                    </span>
                  </p>
                  {hasRadius && (
                    <TextField
                      label={<span className="text-caption">Distance around it (km)</span>}
                      className="w-44"
                      aria-label={`Distance around ${name} in kilometres`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={LIMITS.radiusMaxKm}
                      placeholder={location.type === 'city' ? 'Only the city' : ''}
                      value={location.radiusKm ?? ''}
                      onChange={(event) => {
                        const text = event.target.value;
                        onChange(
                          locations.map((other, i) =>
                            i === index
                              ? { ...other, radiusKm: text === '' ? null : Number(text) }
                              : other,
                          ),
                        );
                      }}
                    />
                  )}
                  <Button
                    size="sm"
                    variant="subtle"
                    aria-label={`Remove ${name}`}
                    onClick={() => {
                      onChange(locations.filter((_, i) => i !== index));
                    }}
                  >
                    <DismissIcon />
                  </Button>
                </div>
                <ProblemText
                  text={problems[path] ?? problems[`${path}.radiusKm`] ?? problems[`${path}.key`]}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PlacementsCard({ draft, edits, onEdit, problems }: StepProps<'ad_set'>) {
  const { placements } = adSetView(draft, edits);
  const platforms = placements.mode === 'manual' ? placements.platforms : [];
  return (
    <Card className="flex flex-col gap-3">
      <RadioGroup
        legend="Where should the ads show?"
        value={placements.mode}
        error={problems.placements}
        options={[
          {
            value: 'automatic',
            label: 'Let Facebook choose',
            description: 'Facebook shows the ad where it works best. This is what it recommends.',
          },
          { value: 'manual', label: 'Choose myself' },
        ]}
        onChange={(mode) => {
          onEdit({
            placements:
              mode === 'automatic' ? { mode } : { mode, platforms: ['facebook', 'instagram'] },
          });
        }}
      />
      {placements.mode === 'manual' && (
        <ChoiceFieldset legend="Show the ads on">
          <div className="flex flex-wrap gap-x-4">
            {(['facebook', 'instagram'] as const).map((platform) => {
              const on = platforms.includes(platform);
              return (
                <Checkbox
                  key={platform}
                  label={PLATFORM_LABELS[platform]}
                  checked={on}
                  // One has to stay: an ad must show somewhere.
                  disabled={on && platforms.length === 1}
                  onChange={(checked) => {
                    onEdit({
                      placements: {
                        mode: 'manual',
                        platforms: checked
                          ? [...platforms, platform]
                          : platforms.filter((other) => other !== platform),
                      },
                    });
                  }}
                />
              );
            })}
          </div>
        </ChoiceFieldset>
      )}
    </Card>
  );
}

function BudgetCard({ draft, edits, onEdit, problems, warnings }: StepProps<'ad_set'>) {
  const view = adSetView(draft, edits);
  const { currency, timezone } = draft.adAccount;
  const total = draft.steps.campaign.data.budgetType === 'lifetime';
  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Budget and dates"
        description={`Amounts are in ${currency} and times in ${timezone}, as in your ad account.`}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField
          label={total ? `Total budget (${currency})` : `Budget per day (${currency})`}
          required
          inputMode="decimal"
          autoComplete="off"
          value={view.budget}
          error={problems.budget ?? problems['budget.amountMinor']}
          hint={warningOr(warnings.budget)}
          onChange={(event) => {
            onEdit({ budget: event.target.value });
          }}
        />
        <TextField
          label="Start"
          type="datetime-local"
          value={view.startsAt}
          hint="Left empty: as soon as the campaign is published."
          error={problems.startsAt}
          onChange={(event) => {
            onEdit({ startsAt: event.target.value });
          }}
        />
        <TextField
          label="End"
          type="datetime-local"
          required={total}
          value={view.endsAt}
          min={view.startsAt || undefined}
          hint={total ? 'A total budget needs an end date.' : 'Left empty: runs until you stop it.'}
          error={problems.endsAt}
          onChange={(event) => {
            onEdit({ endsAt: event.target.value });
          }}
        />
      </div>
    </Card>
  );
}
