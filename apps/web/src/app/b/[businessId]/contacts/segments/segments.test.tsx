/** The segment screens (D35, D47) against the mock API: the list, the builder, the preview and the AI suggestion. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai/ai-usage-context';
import { ToastProvider } from '@/components/ui/toast';
import { accountHandlers } from '@/mocks/accounts';
import { aiHandlers } from '@/mocks/ai';
import { campaignPublishingHandlers } from '@/mocks/campaign-publishing';
import { contactHandlers } from '@/mocks/contacts';
import { getMockContactsData } from '@/mocks/contacts-state';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { mockSegments, segmentHandlers } from './mock';
import { SegmentPage } from './segment-builder';
import { SegmentsPage } from './segments-page';

vi.setConfig({ testTimeout: 30_000 });
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ getToken, isSignedIn: true }) }));

const server = setupServer(
  ...accountHandlers,
  ...aiHandlers,
  // First: `/contacts/segments` must not be read as a contact.
  ...segmentHandlers,
  ...contactHandlers,
  ...campaignPublishingHandlers,
);
beforeAll(() => {
  server.listen();
});
afterAll(() => {
  server.close();
});
afterEach(() => {
  server.resetHandlers();
});
let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
  router.push.mockClear();
});
const CLINIC = 'Sunrise Dental'; // Owner; 24 contacts
const VIEWED = 'Metro Fitness'; // Viewer
function open(name = CLINIC, page = <SegmentsPage />) {
  const { id, locale } = businessOf(db, name);
  renderInBusiness(
    db,
    name,
    <ToastProvider>
      <AiUsageProvider businessId={id} locale={locale}>
        {page}
      </AiUsageProvider>
    </ToastProvider>,
  );
  return id;
}
const saved = (businessId: string) => mockSegments(db, businessId).filter((s) => !s.presetKey);
const row = (name: RegExp) => screen.findByRole('row', { name });
const preview = () => screen.getByRole('status', { name: 'Preview' });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
/** Waits for the builder, then gives a rule of it. */
const rule = async (name: string) => within(await screen.findByRole('group', { name }));

/** A segment that names a tag nobody has. */
function broken(businessId: string) {
  const [segment] = mockSegments(db, businessId);
  if (segment === undefined) throw new Error('no segment');
  segment.name = 'Old friends';
  segment.rules = {
    match: 'all',
    items: [{ field: 'tag', op: 'none', tagIds: ['01942f00-0000-7000-8000-000000000099'] }],
  };
  return segment;
}

describe('the list', () => {
  it('shows the four ready ones with their rules in words and how many people', async () => {
    open();
    const customers = await row(/Customers in the last 90 days/);
    expect(within(customers).getByText('Ready-made')).toBeTruthy();
    expect(within(customers).getByText('Became a customer: in the last 90 days')).toBeTruthy();
    expect(await within(customers).findByRole('cell', { name: '1' })).toBeTruthy();
    expect(screen.getAllByText('Ready-made')).toHaveLength(4);
  });

  it('says which segment needs attention, and does not count it', async () => {
    broken(businessOf(db, CLINIC).id);
    open();
    const old = within(await row(/Old friends/));
    expect(old.getByText('Needs attention')).toBeTruthy();
    expect(old.getByRole('cell', { name: '—' })).toBeTruthy();
  });

  it('deletes one after asking', async () => {
    const user = userEvent.setup();
    const id = open();
    await row(/No activity/);
    await user.click(button('Delete No activity in 60 days'));
    const dialog = within(screen.getByRole('dialog', { name: /Delete “No activity in 60 days”/ }));
    expect(dialog.getByText(/Your contacts stay as they are/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Delete segment' }));
    await waitFor(() => {
      expect(screen.queryByRole('row', { name: /No activity/ })).toBeNull();
    });
    expect(mockSegments(db, id)).toHaveLength(3);
  });

  it('a Viewer sees them and changes nothing', async () => {
    open(VIEWED);
    await row(/No activity/);
    expect(screen.queryByRole('button', { name: /New segment|Delete/ })).toBeNull();
  });

  it('empty, and a failed load that can be tried again', async () => {
    const user = userEvent.setup();
    const list = '*/contacts/segments';
    server.use(
      http.get(list, () => HttpResponse.json({}, { status: 500 }), { once: true }),
      http.get(list, () => HttpResponse.json({ data: [], nextCursor: null })),
    );
    open();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No segments yet')).toBeTruthy();
  });
});

describe('the builder', () => {
  it('counts while the rules are made, tells who may get a message, and saves', async () => {
    const user = userEvent.setup();
    const id = open(CLINIC, <SegmentPage />);
    const first = await rule('Rule 1');
    expect(preview().textContent).toMatch(/Finish the rules/);
    await user.selectOptions(first.getByLabelText('Look at'), 'City');
    await user.type(first.getByLabelText('Cities'), 'hyderabad, COIMBATORE');
    await waitFor(() => {
      expect(preview().textContent).toContain('2 people');
    });
    expect(screen.getByRole('link', { name: 'Pooja Reddy' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Check who may get a message on'), 'WhatsApp');
    await waitFor(() => {
      expect(preview().textContent).toMatch(/can get a WhatsApp message/);
    });

    await user.click(button('Save segment'));
    expect(screen.getByText('Give the segment a name.')).toBeTruthy();
    expect(saved(id)).toEqual([]);
    await user.type(screen.getByLabelText(/^Name/), 'Far away');
    await user.click(button('Save segment'));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/b/${id}/contacts/segments`);
    });
    expect(saved(id)).toMatchObject([
      {
        name: 'Far away',
        rules: {
          match: 'all',
          items: [{ field: 'city', op: 'is', values: ['hyderabad', 'COIMBATORE'] }],
        },
      },
    ]);
  });

  it('joins rules with AND and OR, one group deep', async () => {
    const user = userEvent.setup();
    const id = open(CLINIC, <SegmentPage />);
    const first = await rule('Rule 1');
    await user.selectOptions(first.getByLabelText('Look at'), 'Lead status');
    await user.click(first.getByRole('button', { name: 'New' }));
    await user.click(button('Add a group of rules'));
    const group = await rule('Group 2');
    expect(group.queryByRole('button', { name: /Add a group/ })).toBeNull();
    const inner = await rule('Group 2, rule 1');
    await user.selectOptions(inner.getByLabelText('Look at'), 'Tag');
    await user.selectOptions(inner.getByLabelText('Add a tag'), 'VIP');
    await user.selectOptions(inner.getByLabelText('Add a tag'), 'Braces');
    await user.click(inner.getByRole('button', { name: 'Remove VIP' }));
    await user.click(button('Add a rule to group 2'));
    const second = await rule('Group 2, rule 2');
    await user.selectOptions(second.getByLabelText('Look at'), 'Preferred time');
    await user.click(second.getByRole('button', { name: 'Evening' }));
    await user.type(screen.getByLabelText(/^Name/), 'Mixed');
    await user.click(button('Save segment'));
    await waitFor(() => {
      expect(saved(id)).toHaveLength(1);
    });
    const { tags } = getMockContactsData(db);
    expect(saved(id)[0]?.rules).toMatchObject({
      match: 'all',
      items: [
        { field: 'lead_status', values: ['new'] },
        {
          match: 'any',
          items: [
            { field: 'tag', tagIds: [tags.find((t) => t.name === 'Braces')?.id] },
            { field: 'custom_field', type: 'single_choice', condition: { op: 'is' } },
          ],
        },
      ],
    });
  });

  it('marks what is missing only after a try to save; removing a rule keeps the keyboard focus', async () => {
    const user = userEvent.setup();
    open(CLINIC, <SegmentPage />);
    await rule('Rule 1');
    expect(screen.queryByText('Choose what to look at.')).toBeNull();
    await user.click(button('Save segment'));
    expect(screen.getByText('Choose what to look at.')).toBeTruthy();
    expect(screen.getByText('Finish the marked rules first.')).toBeTruthy();
    await user.click(button('Remove Rule 1'));
    expect(document.activeElement).toBe(button('Add a rule'));
  });

  it('shows which rule needs attention, and saves once it is changed', async () => {
    const user = userEvent.setup();
    const segment = broken(businessOf(db, CLINIC).id);
    open(CLINIC, <SegmentPage segmentId={segment.id} />);
    expect(await screen.findByText('This segment needs attention')).toBeTruthy();
    const first = await rule('Rule 1');
    expect(first.getByText('A tag that is no longer there')).toBeTruthy();
    expect(
      await first.findByText('This tag no longer exists. Change or remove this rule.'),
    ).toBeTruthy();
    await user.click(first.getByRole('button', { name: /^Remove A tag/ }));
    await user.selectOptions(first.getByLabelText('Add a tag'), 'VIP');
    await user.click(button('Save segment'));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalled();
    });
    expect(segment.rules).toMatchObject({ items: [{ field: 'tag', op: 'none' }] });
  });

  it('a name that is taken is said at the name', async () => {
    const user = userEvent.setup();
    const [segment] = mockSegments(db, businessOf(db, CLINIC).id);
    open(CLINIC, <SegmentPage segmentId={segment?.id} />);
    const name = await screen.findByLabelText(/^Name/);
    expect(button('Save segment').disabled).toBe(true);
    await user.clear(name);
    await user.type(name, 'no activity in 60 days');
    await user.click(button('Save segment'));
    expect(await screen.findByText('There is already a segment with this name.')).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('a Viewer reads the rules and the people, and changes nothing', async () => {
    const [segment] = mockSegments(db, businessOf(db, VIEWED).id);
    open(VIEWED, <SegmentPage segmentId={segment?.id} />);
    const first = await rule('Rule 1');
    expect(first.getByLabelText<HTMLSelectElement>('Look at').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /Save|Add|Remove|Suggest/ })).toBeNull();
    await waitFor(() => {
      expect(preview().textContent).toMatch(/\d+ (person|people)/);
    });
  });

  it('another business’s segment is not found', async () => {
    const [segment] = mockSegments(db, businessOf(db, VIEWED).id);
    open(CLINIC, <SegmentPage segmentId={segment?.id} />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('describe who you want', () => {
  const ask = async (sentence: string) => {
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('In your own words'), sentence);
    await user.click(button('Suggest rules'));
    return user;
  };

  it('fills the rules in, with the reason, and saves nothing by itself', async () => {
    const id = open(CLINIC, <SegmentPage />);
    const user = await ask("leads from Meta this month who haven't been contacted");
    expect(await screen.findByText(/AI filled in the rules below/)).toBeTruthy();
    expect(screen.getByText(/I looked for the words I know/)).toBeTruthy();
    const third = await rule('Rule 3');
    expect(third.getByLabelText<HTMLSelectElement>('Look at').value).toBe('lead_status');
    expect(saved(id)).toEqual([]);
    await user.click(button('Remove Rule 2'));
    await user.click(button('Save segment'));
    await waitFor(() => {
      expect(saved(id)).toHaveLength(1);
    });
    expect(saved(id)[0]).toMatchObject({
      name: 'Suggested segment',
      rules: { items: [{ field: 'touch_source' }, { field: 'lead_status' }] },
    });
  });

  it('says what no rule covers', async () => {
    server.use(
      http.post('*/contacts/segments/suggest', () =>
        HttpResponse.json({
          suggestion: {
            name: 'Chennai',
            rules: { match: 'all', items: [{ field: 'city', op: 'is', values: ['Chennai'] }] },
            why: 'I used the city.',
          },
          leftOut: ['who like red'],
          credits: 1,
        }),
      ),
    );
    open(CLINIC, <SegmentPage />);
    await ask('people in Chennai who like red');
    expect(await screen.findByText(/Not covered by any rule: “who like red”/)).toBeTruthy();
  });

  it('leaves the rules alone when it finds none or cannot help', async () => {
    open(CLINIC, <SegmentPage />);
    const first = await rule('Rule 1');
    const user = userEvent.setup();
    await user.selectOptions(first.getByLabelText('Look at'), 'City');
    await user.type(first.getByLabelText('Cities'), 'Pune');
    await ask('people who like red');
    expect(await screen.findByText('AI found no rule for this')).toBeTruthy();
    const message = 'AI is not available right now. Try again, or choose the rules yourself.';
    server.use(
      http.post('*/contacts/segments/suggest', () =>
        HttpResponse.json(
          {
            error: {
              ...{ code: 'SERVICE_UNAVAILABLE', message, requestId: 'r' },
              details: { reason: 'ai_unavailable' },
            },
          },
          { status: 503 },
        ),
      ),
    );
    await user.click(button('Suggest rules'));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(first.getByLabelText<HTMLInputElement>('Cities').value).toBe('Pune');
  });
});
