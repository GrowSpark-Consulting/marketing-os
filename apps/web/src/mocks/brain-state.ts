/**
 * The Business Brain part of the mock database (contracts shared/brain.ts, D17): each business's
 * fields (accepted value and pending AI draft kept apart), the draft log, and the services, offers
 * and audiences. Shared by the brain, brochure, onboarding and dashboard mock groups.
 *
 * Seed:
 * - Sunrise Dental: most of the profile filled in; AI drafts waiting on the tagline (empty field)
 *   and on "Who your customers are" (beside an accepted value); a drafted service and audience.
 * - Green Leaf Café: name, industry and city only.
 * - Metro Fitness, Lotus Yoga Studio: empty.
 */
import {
  BRAIN_FIELD_KEYS,
  BRAIN_FIELDS,
  BRAIN_SCHEMA_VERSION,
  brainSchema,
  type Brain,
  type BrainAudience,
  type BrainFieldKey,
  type BrainOffer,
  type BrainService,
} from '@marketing-os/contracts';
import { getMockDb, uuidv7, type MockDb } from './db';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type MockActor = {
  type: 'user' | 'ai' | 'system';
  userId: string | null;
  name: string | null;
};

export type MockDraft = {
  id: string;
  value: JsonValue;
  instruction: string | null;
  createdAt: string;
};

export type MockFieldRecord = {
  value: JsonValue | null;
  source: 'person' | 'ai' | null;
  updatedAt: string | null;
  updatedBy: MockActor | null;
  draft: MockDraft | null;
};

export type MockDraftStatus = 'pending' | 'accepted' | 'rejected' | 'superseded';

export type MockBrain = {
  businessId: string;
  fields: Record<string, MockFieldRecord>;
  /** Every field draft ever written, by ID, so a replaced draft answers 409 draft_superseded. */
  draftLog: Record<string, { fieldKey: BrainFieldKey; status: MockDraftStatus }>;
  /** Write with AI jobs by job ID: the field, the instruction, and whether it still runs. */
  writes: Record<string, { fieldKey: BrainFieldKey; instruction: string | null }>;
  updatedAt: string;
};

export type MockBrainItem = (BrainService | BrainOffer | BrainAudience) & {
  businessId: string;
  deletedAt: string | null;
};

export type MockBrainData = { brains: MockBrain[]; items: MockBrainItem[] };

type MockDbWithBrain = MockDb & { brainData?: MockBrainData };

const iso = (ms: number) => new Date(ms).toISOString();

export function emptyField(): MockFieldRecord {
  return { value: null, source: null, updatedAt: null, updatedBy: null, draft: null };
}

function seedBrain(db: MockDb, businessId: string): MockBrain {
  return {
    businessId,
    fields: Object.fromEntries(BRAIN_FIELD_KEYS.map((key) => [key, emptyField()])),
    draftLog: {},
    writes: {},
    updatedAt: db.businesses.find((b) => b.id === businessId)?.createdAt ?? iso(Date.now()),
  };
}

function seed(db: MockDb): MockBrainData {
  const data: MockBrainData = { brains: [], items: [] };
  const you = db.users.find((u) => u.id === db.currentUserId);
  const person: MockActor = { type: 'user', userId: you?.id ?? null, name: you?.name ?? null };
  const at = iso(Date.now() - 3 * 24 * 60 * 60 * 1000);

  const fill = (brain: MockBrain, values: Partial<Record<BrainFieldKey, JsonValue>>) => {
    for (const [key, value] of Object.entries(values)) {
      brain.fields[key] = {
        value: value ?? null,
        source: 'person',
        updatedAt: at,
        updatedBy: person,
        draft: null,
      };
    }
  };
  const draft = (brain: MockBrain, key: BrainFieldKey, value: JsonValue, instruction?: string) => {
    const record = brain.fields[key] ?? emptyField();
    const id = uuidv7(Date.now() - 60 * 60 * 1000);
    record.draft = { id, value, instruction: instruction ?? null, createdAt: at };
    brain.fields[key] = record;
    brain.draftLog[id] = { fieldKey: key, status: 'pending' };
  };

  for (const business of db.businesses) {
    const brain = seedBrain(db, business.id);
    data.brains.push(brain);
    if (business.name === 'Sunrise Dental') {
      fill(brain, {
        'profile.businessName': 'Sunrise Dental',
        'profile.description':
          'A family dental clinic in Chennai offering check-ups, cleaning, braces and implants.',
        'profile.industry': 'clinic_health',
        'profile.offerings': 'Check-ups, cleaning, braces, implants and teeth whitening.',
        'profile.customers': 'Families in Adyar and Besant Nagar.',
        'locations.city': 'Chennai',
        'locations.reach': 'local',
        'contact.phone': '+919840011111',
        'tone.voice': ['friendly', 'professional'],
        'tone.languages': ['en', 'ta'],
        'goals.mainGoal': 'more_leads',
        'links.website': 'https://sunrisedental.example.in/',
        'website.platform': 'wordpress',
        'website.metaPixel': false,
        'website.googleAnalytics4': true,
        'website.whatsappButton': false,
      });
      fieldOf(brain, 'website.platform').source = 'ai';
      draft(brain, 'profile.tagline', 'Gentle dental care for the whole family in Chennai.');
      draft(
        brain,
        'profile.customers',
        'Families, working professionals and children in Adyar, Besant Nagar and nearby areas.',
        'Add more detail',
      );
      const item = (
        kind: 'service' | 'offer' | 'audience',
        status: 'accepted' | 'draft',
        fields: Record<string, JsonValue>,
      ) => {
        data.items.push({
          kind,
          id: uuidv7(),
          businessId: business.id,
          status,
          source: status === 'draft' ? 'ai' : 'person',
          createdAt: at,
          updatedAt: at,
          updatedBy: status === 'draft' ? null : person,
          deletedAt: null,
          ...fields,
        } as MockBrainItem);
      };
      item('service', 'accepted', {
        name: 'Dental check-up',
        description: 'Examination and cleaning.',
        price: { amountMinor: 80000, currency: 'INR' },
        priceNote: null,
      });
      item('service', 'draft', {
        name: 'Teeth whitening',
        description: 'One session, about an hour.',
        price: null,
        priceNote: 'Price on request',
      });
      item('offer', 'accepted', {
        title: 'Free check-up for children',
        description: 'Under 12, this month.',
        startsOn: null,
        endsOn: null,
      });
      item('audience', 'draft', {
        name: 'Parents of young children',
        description: 'Looking for a gentle first dentist visit.',
      });
    }
    if (business.name === 'Green Leaf Café') {
      fill(brain, {
        'profile.businessName': 'Green Leaf Café',
        'profile.industry': 'restaurant_food',
        'locations.city': 'Bengaluru',
      });
    }
  }
  return data;
}

/** The Brain data, seeded on first use (older saved copies have none). */
export function getMockBrainData(db: MockDb = getMockDb()): MockBrainData {
  const withBrain = db as MockDbWithBrain;
  withBrain.brainData ??= seed(db);
  return withBrain.brainData;
}

/** The Brain of one business (created empty for a business made after the seed). */
export function getMockBrain(db: MockDb, businessId: string): MockBrain {
  const data = getMockBrainData(db);
  let brain = data.brains.find((b) => b.businessId === businessId);
  if (brain === undefined) {
    brain = seedBrain(db, businessId);
    data.brains.push(brain);
  }
  return brain;
}

export function fieldOf(brain: MockBrain, key: BrainFieldKey): MockFieldRecord {
  brain.fields[key] ??= emptyField();
  return brain.fields[key];
}

/** Marks a field's pending draft as replaced (a hand edit, a newer AI draft, a confirmed scan). */
export function supersedeDraft(brain: MockBrain, key: BrainFieldKey): void {
  const record = fieldOf(brain, key);
  if (record.draft) {
    const log = brain.draftLog[record.draft.id];
    if (log) log.status = 'superseded';
    record.draft = null;
  }
}

/** Saves an accepted value (null clears) and discards the field's pending draft. */
export function setFieldValue(
  brain: MockBrain,
  key: BrainFieldKey,
  value: JsonValue | null,
  source: 'person' | 'ai',
  actor: MockActor,
): void {
  supersedeDraft(brain, key);
  const now = iso(Date.now());
  brain.fields[key] =
    value === null
      ? emptyField()
      : { value, source, updatedAt: now, updatedBy: actor, draft: null };
  brain.updatedAt = now;
}

/** Saves a new AI draft for a field, replacing a pending one. */
export function setFieldDraft(
  brain: MockBrain,
  key: BrainFieldKey,
  value: JsonValue,
  instruction: string | null,
): string {
  supersedeDraft(brain, key);
  const id = uuidv7();
  fieldOf(brain, key).draft = { id, value, instruction, createdAt: iso(Date.now()) };
  brain.draftLog[id] = { fieldKey: key, status: 'pending' };
  brain.updatedAt = iso(Date.now());
  return id;
}

export function activeItems(db: MockDb, businessId: string): MockBrainItem[] {
  return getMockBrainData(db).items.filter((i) => i.businessId === businessId && !i.deletedAt);
}

export function toItem(record: MockBrainItem): BrainService | BrainOffer | BrainAudience {
  const { businessId: _businessId, deletedAt: _deletedAt, ...item } = record;
  return item;
}

/** GET …/brain: every field, always present; checked against the contract. */
export function toBrain(db: MockDb, brain: MockBrain): Brain {
  const fields = Object.fromEntries(
    BRAIN_FIELD_KEYS.map((key) => {
      const record = fieldOf(brain, key);
      return [
        key,
        {
          value: record.value,
          source: record.source,
          updatedAt: record.updatedAt,
          updatedBy: record.updatedBy,
          draft: record.draft,
        },
      ];
    }),
  );
  const fieldDrafts = BRAIN_FIELD_KEYS.filter((key) => fieldOf(brain, key).draft !== null).length;
  const itemDrafts = activeItems(db, brain.businessId).filter((i) => i.status === 'draft').length;
  return brainSchema.parse({
    schemaVersion: BRAIN_SCHEMA_VERSION,
    fields,
    pendingDraftCount: fieldDrafts + itemDrafts,
    updatedAt: brain.updatedAt,
  });
}

/** True when the field has an accepted value (a draft alone does not count, D17). */
export function hasAcceptedValue(brain: MockBrain, key: BrainFieldKey): boolean {
  const value = fieldOf(brain, key).value;
  return value !== null && !(Array.isArray(value) && value.length === 0);
}

/** GET …/brain/completeness. */
export function completenessOf(brain: MockBrain) {
  const missing = (flag: 'required' | 'recommended') =>
    BRAIN_FIELDS.filter((f) => f[flag] && !hasAcceptedValue(brain, f.key)).map((f) => ({
      key: f.key,
      section: f.section,
    }));
  const requiredTotal = BRAIN_FIELDS.filter((f) => f.required).length;
  const recommendedTotal = BRAIN_FIELDS.filter((f) => f.recommended).length;
  const missingRequired = missing('required');
  const missingRecommended = missing('recommended');
  const requiredDone = requiredTotal - missingRequired.length;
  const recommendedDone = recommendedTotal - missingRecommended.length;
  const total = requiredTotal + recommendedTotal;
  return {
    requiredTotal,
    requiredDone,
    recommendedTotal,
    recommendedDone,
    percent: total === 0 ? 100 : Math.floor(((requiredDone + recommendedDone) * 100) / total),
    missingRequired,
    missingRecommended,
  };
}

export function actorFor(db: MockDb, userId: string): MockActor {
  const user = db.users.find((u) => u.id === userId);
  return { type: 'user', userId, name: user?.name ?? user?.email ?? null };
}
