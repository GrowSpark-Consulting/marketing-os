/**
 * Test helper: a messaging provider that sends nothing (D44). It keeps what it was asked to send and, like a real module must,
 * sends once per idempotency key. Not used in production.
 */
import type { LeadReplyChannel } from '@marketing-os/contracts';
import type { LeadReplyRequest, LeadReplySender } from './lead-reply.js';

export interface FakeLeadReplySender extends LeadReplySender {
  /** What really went out. */
  readonly sent: LeadReplyRequest[];
  /** Every call, repeats included. */
  readonly calls: LeadReplyRequest[];
  /** An approved template exists. */
  template: boolean;
  /** The channel cannot reach anybody. */
  undeliverable: boolean;
  /** The next calls fail with these, before anything is sent. */
  readonly failures: Error[];
}

export function fakeLeadReplySender(channel: LeadReplyChannel): FakeLeadReplySender {
  const sent: LeadReplyRequest[] = [];
  const calls: LeadReplyRequest[] = [];
  const failures: Error[] = [];
  return {
    channel,
    sent,
    calls,
    failures,
    template: true,
    undeliverable: false,
    hasApprovedTemplate() {
      return Promise.resolve(this.template);
    },
    send(_ctx, request) {
      calls.push(request);
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      if (this.undeliverable) return Promise.resolve({ status: 'undeliverable' });
      if (!sent.some((s) => s.idempotencyKey === request.idempotencyKey)) sent.push(request);
      return Promise.resolve({ status: 'sent', messageId: `fake-${request.idempotencyKey}` });
    },
  };
}
