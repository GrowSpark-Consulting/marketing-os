/**
 * Request and job context (Week 1 plan day 2), carried with AsyncLocalStorage so any code running
 * for a request or job can read who is acting and for which business without passing it around.
 *
 *   runWithContext({ requestId, actorType, database }, handler)   // API middleware, worker
 *   getContext().setUser(userId)                                  // authenticate (day 3)
 *   getContext().setBusiness({ businessId, role })                // requireBusiness (day 3)
 *   getContext().db.businessSetting.findMany()                    // tenant-scoped (rule 3)
 *   ctx.db.featureFlag.create({ data: { businessId: ctx.requireBusinessId(), key } })
 *
 * The user and business can each be set once per context and never changed, so no code path can
 * switch a request to another business halfway through. `ctx.db` exists only once a business is
 * set; it is the tenant-scoped client, never the raw Prisma client.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ActorType, Role } from '@marketing-os/contracts';
import type { Database, TenantClient } from '@marketing-os/db';

/** The part of the database handle the context needs (tests pass a stub). */
export type TenantDatabase = Pick<Database, 'forBusiness'>;

export interface ContextInit {
  /** The request ID (X-Request-Id) or, for a job, the job ID. Same value in logs and Sentry. */
  requestId: string;
  /**
   * Follows one piece of work from the request into every job it causes (logs, Sentry). A request
   * uses its request ID; a job carries the correlation ID of the request that queued it.
   * Default: the request ID.
   */
  correlationId?: string;
  actorType: ActorType;
  database: TenantDatabase;
  userId?: string;
  /** Jobs set it from their payload (CLAUDE.md rule 8); requests set it in requireBusiness. */
  businessId?: string;
  role?: Role;
}

export interface BusinessContextInit {
  businessId: string;
  role?: Role;
}

/** Thrown when context is missing or misused. A bug in our code: reported as 500 INTERNAL. */
export class ContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextError';
  }
}

export class ExecutionContext {
  readonly requestId: string;
  readonly correlationId: string;
  readonly actorType: ActorType;
  readonly #database: TenantDatabase;
  #userId: string | undefined;
  #businessId: string | undefined;
  #role: Role | undefined;
  #db: TenantClient | undefined;
  #recentLoginVerified = false;

  constructor(init: ContextInit) {
    if (init.requestId === '') throw new ContextError('A context needs a request or job ID.');
    if (init.correlationId === '') throw new ContextError('A correlation ID cannot be empty.');
    this.requestId = init.requestId;
    this.correlationId = init.correlationId ?? init.requestId;
    this.actorType = init.actorType;
    this.#database = init.database;
    this.#userId = init.userId;
    if (init.businessId !== undefined) {
      this.setBusiness({
        businessId: init.businessId,
        ...(init.role === undefined ? {} : { role: init.role }),
      });
    } else if (init.role !== undefined) {
      throw new ContextError('A role needs a business.');
    }
  }

  get userId(): string | undefined {
    return this.#userId;
  }

  get businessId(): string | undefined {
    return this.#businessId;
  }

  get role(): Role | undefined {
    return this.#role;
  }

  /**
   * The current business ID; throws if none is set. Pass it as `businessId` when creating rows:
   * Prisma's types require it, and the tenant client checks it is the current business.
   */
  requireBusinessId(): string {
    if (this.#businessId === undefined) {
      throw new ContextError('No business in the current context.');
    }
    return this.#businessId;
  }

  /** The tenant-scoped client for the current business. Throws if no business is set. */
  get db(): TenantClient {
    if (this.#db === undefined) {
      throw new ContextError('No business in the current context: ctx.db needs a business.');
    }
    return this.#db;
  }

  /**
   * True once requireRecentLogin has checked, in this request, that the user signed in within the
   * last few minutes (CLAUDE.md rule 12). packages/vault requires it before a user changes a secret.
   */
  get recentLoginVerified(): boolean {
    return this.#recentLoginVerified;
  }

  /** Called by requireRecentLogin (apps/api) after its check passed. Needs a signed-in user. */
  markRecentLogin(): void {
    if (this.actorType !== 'user' || this.#userId === undefined) {
      throw new ContextError('A recent sign-in can only be recorded for a signed-in user.');
    }
    this.#recentLoginVerified = true;
  }

  setUser(userId: string): void {
    if (this.#userId !== undefined && this.#userId !== userId) {
      throw new ContextError('The user of a context cannot change.');
    }
    this.#userId = userId;
  }

  setBusiness({ businessId, role }: BusinessContextInit): void {
    // Validates the ID (UUID) and creates the tenant client once.
    const db = this.#database.forBusiness(businessId);
    const normalised = businessId.toLowerCase();
    if (this.#businessId !== undefined && this.#businessId !== normalised) {
      throw new ContextError('The business of a context cannot change.');
    }
    if (this.#role !== undefined && role !== undefined && this.#role !== role) {
      throw new ContextError('The role of a context cannot change.');
    }
    this.#businessId = normalised;
    this.#role ??= role;
    this.#db ??= db;
  }
}

const storage = new AsyncLocalStorage<ExecutionContext>();

/** Runs `fn` (and everything it awaits or schedules) inside a new context. */
export function runWithContext<T>(init: ContextInit, fn: () => T): T {
  return storage.run(new ExecutionContext(init), fn);
}

/** The current context. Throws outside a request or job: that is a bug, never a silent default. */
export function getContext(): ExecutionContext {
  const context = storage.getStore();
  if (context === undefined) {
    throw new ContextError('No request or job context. Run this code inside runWithContext.');
  }
  return context;
}

/** The current context, or undefined (for logging and error reporting only). */
export function findContext(): ExecutionContext | undefined {
  return storage.getStore();
}
