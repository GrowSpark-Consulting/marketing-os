/**
 * What happens around a new lead (Week 7; D44). Contract: packages/contracts/src/shared/lead-replies.ts.
 *
 *   GET   …/lead-response/settings   any member
 *   PATCH …/lead-response/settings   Owner, Admin (business.settings)
 */
import {
  leadResponseSettingsSchema,
  updateLeadResponseSettingsRequestSchema,
} from '@marketing-os/contracts';
import { readLeadResponseSettings, updateLeadResponseSettings } from '@marketing-os/gateway';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';

export const getLeadResponseSettingsHandler: RequestHandler = async (_req, res) => {
  sendJson(res, leadResponseSettingsSchema, await readLeadResponseSettings());
};

export const updateLeadResponseSettingsHandler: RequestHandler = async (req, res) => {
  const input = parseInput(updateLeadResponseSettingsRequestSchema, req.body);
  sendJson(res, leadResponseSettingsSchema, await updateLeadResponseSettings(input));
};
