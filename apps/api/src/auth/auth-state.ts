/**
 * The signed-in user of a request, set by `authenticate`. Kept per request object (WeakMap), so it
 * cannot leak between requests and needs no Express type augmentation.
 */
import { ContextError } from '@marketing-os/core';
import type { Request } from 'express';

export interface AuthState {
  /** Our users.id. */
  userId: string;
  /** Verified, lower-cased email from the sign-in provider (synced to users.email). */
  email: string;
  name: string | null;
  /** When the person last signed in or re-verified, from the sign-in adapter; null if unknown. */
  lastSignInAt: Date | null;
}

const states = new WeakMap<Request, AuthState>();

export function setAuth(req: Request, state: AuthState): void {
  if (states.has(req)) throw new ContextError('The signed-in user of a request cannot change.');
  states.set(req, Object.freeze({ ...state }));
}

/** The signed-in user. Throws (a bug: 500) if `authenticate` did not run before this handler. */
export function authOf(req: Request): AuthState {
  const state = states.get(req);
  if (state === undefined) {
    throw new ContextError('No signed-in user: mount authenticate before this handler.');
  }
  return state;
}
