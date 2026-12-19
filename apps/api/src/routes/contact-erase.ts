/**
 * "Delete my data" (Week 2 plan day 11; CLAUDE.md rules 12 and 19; D19):
 *   POST …/contacts/{contactId}/erase  → 202 { jobId }  (Owner + recent sign-in, Idempotency-Key)
 *
 * Goes through the gateway action `contacts.erase`: the contact is hidden at once (404 everywhere,
 * never restorable, a soft-deleted contact included) and the erase job removes it for good. A
 * contact whose erase was already requested, an unknown ID and another business's contact are 404.
 */
import { eraseContactResponseSchema } from '@marketing-os/contracts';
import { getContext, NotFoundError } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { sendJson } from '../http.js';
import { isUuid } from '../services/contacts.js';
import type { RouteDependencies } from './deps.js';

type ContactParams = { contactId: string };

export function eraseContactHandler(deps: RouteDependencies): RequestHandler<ContactParams> {
  return async (req, res) => {
    const { contactId } = req.params;
    if (!isUuid(contactId)) throw new NotFoundError();
    const found = await getContext().db.contact.findFirst({
      where: { id: contactId, eraseRequestedAt: null },
      select: { id: true },
    });
    if (found === null) throw new NotFoundError();
    // The action hides the contact in the transaction that queues the job (a race is 404 there).
    const result = await deps.gateway.execute({ type: 'contacts.erase', input: { contactId } });
    if (result.outcome !== 'queued') throw new Error('contacts.erase never waits for approval.');
    sendJson(res, eraseContactResponseSchema, { jobId: result.jobId }, 202);
  };
}
