/**
 * POST /businesses, GET and PATCH /businesses/{businessId} (Week 1 plan day 3).
 */
import { randomBytes } from 'node:crypto';
import {
  businessSchema,
  createBusinessRequestSchema,
  updateBusinessRequestSchema,
} from '@marketing-os/contracts';
import { getContext, NotFoundError } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { authOf } from '../auth/auth-state.js';
import { currentRole } from '../auth/require-business.js';
import { definedOnly, parseInput, sendJson } from '../http.js';
import { toBusinessResponse } from './mappers.js';
import type { RouteDependencies } from './deps.js';

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** URL-safe slug from the name plus a random suffix, e.g. "growspark-k3m9qa". Globally unique. */
export function makeSlug(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const suffix = [...randomBytes(6)].map((b) => SLUG_ALPHABET[b % SLUG_ALPHABET.length]).join('');
  return `${base === '' ? 'business' : base}-${suffix}`;
}

/** POST /businesses: any signed-in user; they become its Owner. */
export function createBusinessHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const input = parseInput(createBusinessRequestSchema, req.body);
    const { userId } = authOf(req);
    const business = await deps.identity.createBusinessWithOwner(userId, {
      ...definedOnly(input),
      name: input.name,
      slug: makeSlug(input.name),
    });
    sendJson(res, businessSchema, toBusinessResponse(business, 'owner'), 201);
  };
}

async function currentBusiness() {
  const ctx = getContext();
  const business = await ctx.db.business.findFirst({ where: { deletedAt: null } });
  if (business === null) throw new NotFoundError();
  return business;
}

export const getBusinessHandler: RequestHandler = async (_req, res) => {
  const business = await currentBusiness();
  sendJson(res, businessSchema, toBusinessResponse(business, currentRole()));
};

export const updateBusinessHandler: RequestHandler = async (req, res) => {
  const input = parseInput(updateBusinessRequestSchema, req.body);
  const ctx = getContext();
  await currentBusiness();
  const business = await ctx.db.business.update({
    where: { id: ctx.requireBusinessId() },
    data: definedOnly(input),
  });
  sendJson(res, businessSchema, toBusinessResponse(business, currentRole()));
};
