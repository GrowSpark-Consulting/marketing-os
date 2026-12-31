/** Autonomy and limits (D39): what the fields send, and the screen against the mock API. */
import type { Autonomy } from '@marketing-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { accountHandlers } from '@/mocks/accounts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { aiControlHandlers, mockAiControl } from '../ai/mock';
import { AutonomyPage } from './autonomy-page';
import { changesOf, valuesOf, type Values } from './model';

vi.setConfig({ testTimeout: 20_000 });
const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ getToken, isSignedIn: true }) }));

const server = setupServer(...accountHandlers, ...aiControlHandlers);
let sent: unknown[] = [];
beforeAll(() => {
  server.listen();
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'PATCH') {
      void request
        .clone()
        .json()
        .then((body: unknown) => sent.push(body));
    }
  });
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
  sent = [];
});
const OWNED = 'Sunrise Dental';
const open = (name = OWNED) =>
  renderInBusiness(
    db,
    name,
    <ToastProvider>
      <AutonomyPage />
    </ToastProvider>,
  );
const field = (name: RegExp) => screen.findByRole<HTMLInputElement>('textbox', { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

describe('what the fields send', () => {
  const saved = (): Autonomy => mockAiControl(db, businessOf(db, OWNED).id).autonomy;
  const change = (part: Partial<Values>, from = saved()) =>
    changesOf(from, { ...valuesOf(from), ...part }, 'INR');

  it('nothing when nothing changed', () => {
    expect(change({})).toEqual({ body: {}, errors: {} });
  });
  it('only what changed, in minor units; 0 turns an Autopilot limit off', () => {
    expect(change({ percent: '12.5', spend: '1,500', people: '250' }).body).toEqual({
      limits: {
        budgetChangePercentPerDay: 12.5,
        autopilotSpend: { amountMinor: 150_000, currency: 'INR' },
        autopilotPeople: 250,
      },
    });
    const from = saved();
    from.limits.autopilotPeople = 10;
    from.limits.autopilotSpend = { amountMinor: 100, currency: 'INR' };
    expect(change({ spend: '0', people: '' }, from).body).toEqual({
      limits: { autopilotSpend: null, autopilotPeople: null },
    });
  });
  it('an empty amount is "percentage only"; 0 is refused, because it would allow more', () => {
    expect(change({ amount: '' }).body).toEqual({ limits: { budgetChangePerDay: null } });
    expect(change({ amount: '0' }).errors.amount).toMatch(/set the percentage to 0/);
  });
  it('keeps the currency a limit was saved in', () => {
    const from = saved();
    from.limits.budgetChangePerDay = { amountMinor: 5000, currency: 'USD' };
    expect(change({ amount: '60' }, from).body).toEqual({
      limits: { budgetChangePerDay: { amountMinor: 6000, currency: 'USD' } },
    });
  });
  it('says what is wrong with a field', () => {
    const { errors } = change({ percent: '101', spend: 'x', people: '1.5', expiry: '0' });
    expect(Object.keys(errors).sort()).toEqual(['expiry', 'people', 'percent', 'spend']);
    expect(change({ expiry: '721' }).errors.expiry).toBeTruthy();
    expect(change({ expiry: '48' }).body).toEqual({ approvalExpiryHours: 48 });
  });
});

describe('the screen', () => {
  it('starts with the safe defaults and shows the rules of the chosen level', async () => {
    const user = userEvent.setup();
    open();
    expect((await field(/^Percent per day/)).value).toBe('20');
    expect((await field(/^Amount per day/)).value).toBe('2000.00');
    expect((await field(/^Most it may spend/)).value).toBe('0');
    expect((await field(/^Most people/)).value).toBe('0');
    expect(button('Save changes').disabled).toBe(true);
    const reply = /^Reply to a new lead/;
    const ai = () =>
      within(screen.getByRole('row', { name: reply })).getAllByRole('cell')[1]?.textContent;
    expect(ai()).toBe('Does it');
    await user.click(screen.getByRole('radio', { name: /^Manual/ }));
    expect(ai()).toBe('Asks for approval');
  });

  it('an Admin saves a limit', async () => {
    const user = userEvent.setup();
    open('Green Leaf Café');
    const percent = await field(/^Percent per day/);
    await user.clear(percent);
    await user.type(percent, '300');
    await user.click(button('Save changes'));
    expect(await screen.findByText('Enter a number from 0 to 100.')).toBeTruthy();
    expect(sent).toEqual([]);
    await user.clear(percent);
    await user.type(percent, '10');
    await user.click(button('Save changes'));
    expect(await screen.findByText('Autonomy and limits saved')).toBeTruthy();
    expect(sent).toEqual([{ limits: { budgetChangePercentPerDay: 10 } }]);
  });

  it('Autopilot only after a confirm step that names its limits', async () => {
    const user = userEvent.setup();
    const { id } = open();
    await user.click(await screen.findByRole('radio', { name: /^Autopilot/ }));
    const people = await field(/^Most people/);
    await user.clear(people);
    await user.type(people, '50');
    await user.click(button('Save changes'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn on Autopilot?' }));
    expect(dialog.getByText('Spend: nothing without approval.')).toBeTruthy();
    expect(dialog.getByText('Messages: to up to 50 people with one action.')).toBeTruthy();
    expect(sent).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Turn on Autopilot' }));
    expect(await screen.findByText('Autonomy and limits saved')).toBeTruthy();
    expect(mockAiControl(db, id).autonomy).toMatchObject({
      autonomyLevel: 'autopilot',
      limits: { autopilotPeople: 50, autopilotSpend: null },
    });
  });

  it('a Viewer reads and cannot change anything', async () => {
    open('Metro Fitness');
    expect((await field(/^Percent per day/)).disabled).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Assist/ }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.getByText('Only Owners and Admins can change these settings.')).toBeTruthy();
  });

  it('a failed load can be tried again', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/autonomy', () => HttpResponse.json({}, { status: 500 }), { once: true }),
    );
    open();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await field(/^Percent per day/)).toBeTruthy();
  });
});
