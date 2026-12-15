/**
 * Roles (D2) and actor types (CLAUDE.md rule 18), shared by the API, the worker and the web app.
 * JSON values are lower-case.
 */
import { z } from 'zod';

/** Business membership roles, highest first (D2). */
export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/** Who performs an action: a signed-in user, the AI, or the system (jobs, webhooks). */
export const ACTOR_TYPES = ['user', 'ai', 'system'] as const;
export const actorTypeSchema = z.enum(ACTOR_TYPES);
export type ActorType = z.infer<typeof actorTypeSchema>;
