/**
 * Input and output helpers for route handlers (CLAUDE.md rule 10): every input is parsed with its
 * Zod schema (ZodError → 400 VALIDATION_ERROR), every response is shaped by its strict schema. A
 * response that does not match is a bug: 500 INTERNAL, and nothing is sent.
 */
import { InternalError } from '@marketing-os/core';
import type { Response } from 'express';
import type { z } from 'zod';

export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  return schema.parse(value);
}

export function sendJson<S extends z.ZodType>(
  res: Response,
  schema: S,
  body: z.input<S>,
  status = 200,
): void {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new InternalError('Something went wrong.', { cause: result.error });
  }
  res.status(status).json(result.data);
}

export function sendNoContent(res: Response): void {
  res.status(204).end();
}

/** Drops keys whose value is undefined (optional input fields that were not sent). */
export function definedOnly<T extends Record<string, unknown>>(
  value: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}
