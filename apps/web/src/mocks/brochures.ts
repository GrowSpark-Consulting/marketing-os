/**
 * Mock handlers for brochures (contracts shared/brain-sources.ts, D17, D20), in the `brain` group:
 * ask for an upload link, PUT to mock storage (storage.ts), complete, extraction (a `brain.extract`
 * job that checks the real type from the first bytes), the found items and confirm.
 *
 * The mock "finds" a few items from the file name: nothing is read from the file's text.
 */
import {
  brochureSchema,
  confirmFoundItemsResultSchema,
  createBrochureRequestSchema,
  createBrochureResponseSchema,
  foundItemsSchema,
  type Brochure,
  type FoundItem,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { addMockAiJob, getMockAi, registerMockJobKind, settleMockJob, type MockAiJob } from './ai';
import { actorFor, getMockBrain, toBrain, type MockActor } from './brain-state';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';
import { buildFoundItems, confirmFound, toFoundItems, type MockFoundSpec } from './found-items';
import { conflict, handle, noContent, notFound, ok, parseInput, readBody } from './respond';
import { createMockUpload, deleteMockObject, sniffMockType, uploadedMockObject } from './storage';

const API = `${API_BASE_URL}/api/v1`;
const BROCHURES = `${API}/businesses/:businessId/brain/brochures`;
const UPLOAD_LIFETIME_MS = 60 * 60 * 1000;
const EXTRACT_TASK = 'brain.extract';

type MockBrochure = Brochure & {
  businessId: string;
  objectId: string;
  found: FoundItem[] | null;
  confirmedBy: MockActor | null;
};

type MockDbWithBrochures = MockDb & { brochures?: MockBrochure[] };

function brochures(db: MockDb): MockBrochure[] {
  const withBrochures = db as MockDbWithBrochures;
  withBrochures.brochures ??= [];
  return withBrochures.brochures;
}

function toBrochure(record: MockBrochure): Brochure {
  const { businessId: _b, objectId: _o, found: _f, confirmedBy: _c, ...brochure } = record;
  return brochureSchema.parse(brochure);
}

/** What the declared type's first bytes must look like. */
const EXPECTED_SNIFF: Record<string, ReturnType<typeof sniffMockType>> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'zip',
  'text/plain': 'text',
};

function foundSpecs(fileName: string): MockFoundSpec[] {
  const title =
    fileName
      .replace(/\.[a-z]+$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim() || 'Brochure';
  return [
    {
      group: 'offerings',
      target: { type: 'field', key: 'profile.offerings' },
      label: 'What you sell',
      value: `Services listed in “${title}”: consultations, treatments and follow-up care.`,
      confidence: 'high',
    },
    {
      group: 'offerings',
      target: { type: 'item', kind: 'service' },
      label: 'Service',
      value: {
        name: 'Consultation',
        description: 'First visit and advice.',
        priceNote: 'Price on request',
      },
      confidence: 'high',
    },
    {
      group: 'business',
      target: { type: 'field', key: 'profile.testimonials' },
      label: 'Testimonials',
      value: ['“Friendly staff and no waiting.”'],
      confidence: 'low',
    },
    {
      group: 'contact',
      target: { type: 'field', key: 'contact.phone' },
      label: 'Phone',
      value: '+919840022222',
      confidence: 'low',
    },
  ];
}

/** The extraction job: checks the real type, then "finds" items (or fails as the worker would). */
registerMockJobKind(EXTRACT_TASK, (db: MockDb, job: MockAiJob) => {
  const record = brochures(db).find((b) => b.jobId === job.id);
  if (record === undefined || record.status !== 'extracting') return { failureCode: null };
  const object = uploadedMockObject(db, record.businessId, record.objectId);
  const now = new Date().toISOString();
  record.finishedAt = now;
  record.jobId = null;
  if (object === undefined || sniffMockType(object) !== EXPECTED_SNIFF[record.contentType]) {
    record.status = 'failed';
    record.failureReason = object === undefined ? 'upload_missing' : 'wrong_type';
    return { failureCode: null };
  }
  const brain = getMockBrain(db, record.businessId);
  record.found = buildFoundItems(brain, foundSpecs(record.fileName), {
    type: 'file',
    fileName: record.fileName,
  });
  record.foundCount = record.found.length;
  record.status = 'ready';
  return { failureCode: null };
});

function context(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  return { db, auth, business, role };
}

/** The brochure of this business; another business's (or a removed) brochure is 404. */
function findBrochure(db: MockDb, businessId: string, id: string): MockBrochure {
  const record = brochures(db).find((b) => b.id === id && b.businessId === businessId);
  if (record === undefined) throw notFound('Brochure not found.');
  // Moves time on: an abandoned upload expires, a finished extraction is settled.
  if (
    record.status === 'uploading' &&
    Date.now() - Date.parse(record.createdAt) > UPLOAD_LIFETIME_MS
  ) {
    record.status = 'failed';
    record.failureReason = 'upload_expired';
    record.finishedAt = new Date().toISOString();
    deleteMockObject(db, record.objectId);
  }
  if (record.status === 'extracting' && record.jobId) {
    const job = getMockAi(db).jobs.find((j) => j.id === record.jobId);
    if (job) settleMockJob(db, job);
  }
  return record;
}

export const brochureHandlers = [
  http.post(BROCHURES, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(createBrochureRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const { objectId, upload } = createMockUpload(db, {
          businessId: business.id,
          contentType: body.contentType,
          sizeBytes: body.sizeBytes,
        });
        const record: MockBrochure = {
          id: uuidv7(),
          businessId: business.id,
          objectId,
          fileName: body.fileName,
          contentType: body.contentType,
          sizeBytes: body.sizeBytes,
          status: 'uploading',
          failureReason: null,
          jobId: null,
          foundCount: 0,
          confirmedAt: null,
          createdAt: new Date().toISOString(),
          finishedAt: null,
          found: null,
          confirmedBy: null,
        };
        brochures(db).push(record);
        saveMockDb();
        return ok(createBrochureResponseSchema, { brochure: toBrochure(record), upload }, 201);
      });
    }),
  ),

  http.post(`${BROCHURES}/:brochureId/complete`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      const record = findBrochure(db, business.id, String(params.brochureId));
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        if (record.status !== 'uploading') {
          throw conflict('invalid_state', 'This brochure is not waiting for its upload.');
        }
        if (uploadedMockObject(db, business.id, record.objectId) === undefined) {
          record.status = 'failed';
          record.failureReason = 'upload_missing';
          record.finishedAt = new Date().toISOString();
        } else {
          const job = addMockAiJob(db, {
            businessId: business.id,
            userId: auth.userId,
            name: EXTRACT_TASK,
          });
          record.status = 'extracting';
          record.jobId = job.id;
        }
        saveMockDb();
        return ok(brochureSchema, toBrochure(record), 202);
      });
    }),
  ),

  http.get(`${BROCHURES}/:brochureId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business } = context(request, String(params.businessId));
      const record = findBrochure(db, business.id, String(params.brochureId));
      saveMockDb();
      return ok(brochureSchema, toBrochure(record));
    }),
  ),

  http.get(`${BROCHURES}/:brochureId/found-items`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business } = context(request, String(params.businessId));
      const record = findBrochure(db, business.id, String(params.brochureId));
      if (record.status !== 'ready' || record.found === null) {
        throw conflict('invalid_state', 'This brochure has not been read yet.');
      }
      return ok(
        foundItemsSchema,
        toFoundItems(record.found, record.confirmedAt, record.confirmedBy),
      );
    }),
  ),

  http.post(`${BROCHURES}/:brochureId/confirm`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = context(request, String(params.businessId));
      const record = findBrochure(db, business.id, String(params.brochureId));
      requirePermission(role, 'drafts.write');
      const body = await readBody(request);
      return idempotent(request, auth, db, () => {
        if (record.status !== 'ready' || record.found === null) {
          throw conflict('invalid_state', 'This brochure has not been read yet.');
        }
        if (record.confirmedAt !== null) {
          throw conflict('already_confirmed', 'These items were already saved.');
        }
        const brain = getMockBrain(db, business.id);
        const actor = actorFor(db, auth.userId);
        const saved = confirmFound(db, brain, record.found, body, actor);
        record.confirmedAt = new Date().toISOString();
        record.confirmedBy = actor;
        saveMockDb();
        return ok(confirmFoundItemsResultSchema, { ...saved, brain: toBrain(db, brain) });
      });
    }),
  ),

  http.delete(`${BROCHURES}/:brochureId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role } = context(request, String(params.businessId));
      const record = findBrochure(db, business.id, String(params.brochureId));
      requirePermission(role, 'drafts.write');
      deleteMockObject(db, record.objectId);
      (db as MockDbWithBrochures).brochures = brochures(db).filter((b) => b.id !== record.id);
      saveMockDb();
      return noContent();
    }),
  ),
];
