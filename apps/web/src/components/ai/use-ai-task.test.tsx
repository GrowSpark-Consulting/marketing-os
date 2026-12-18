import type { AiEstimate } from '@marketing-os/contracts';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { useAiTask, type StartAiTask } from './use-ai-task';

const api = { estimateAi: vi.fn(), muteAiReminder: vi.fn() };
const toast = { show: vi.fn() };
vi.mock('@/lib/api/hooks', () => ({ useApi: () => api }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => toast }));

const estimate = (overrides: Partial<AiEstimate> = {}): AiEstimate => ({
  task: 'content.website',
  taskLabel: 'Website builder',
  tier: 'heavy',
  unit: 'page',
  units: 3,
  maxUnits: 30,
  estimatedCredits: 300,
  percentOfAllowance: 30,
  creditsUsed: 120,
  allowanceCredits: 1000,
  level: 'ok',
  requiresConfirmation: true,
  blocked: false,
  ...overrides,
});

type Run = ReturnType<typeof useAiTask>['run'];
const holder: { run?: Run } = {};
const run: Run = (request, begin) => {
  if (holder.run === undefined) throw new Error('Render the harness first');
  return holder.run(request, begin);
};
function Harness({ canRemember = true }: { canRemember?: boolean }) {
  const task = useAiTask('business-1', { locale: 'en-IN', canRemember });
  useEffect(() => {
    holder.run = task.run;
  });
  return task.notice;
}

const dialog = () => screen.getByRole('dialog', { hidden: true });
const button = (name: string) => within(dialog()).getByRole('button', { name, hidden: true });

beforeEach(() => {
  api.estimateAi.mockReset();
  api.muteAiReminder.mockReset();
  toast.show.mockReset();
});

function start(): { result: Promise<string | undefined>; begin: ReturnType<typeof vi.fn> } {
  const begin = vi.fn<StartAiTask<string>>(() => Promise.resolve('job-1'));
  let result!: Promise<string | undefined>;
  act(() => {
    result = run({ task: 'content.website', units: 3 }, begin);
  });
  return { result, begin };
}

describe('useAiTask', () => {
  it('starts light work straight away, without the notice', async () => {
    api.estimateAi.mockResolvedValue(estimate({ tier: 'light', requiresConfirmation: false }));
    render(<Harness />);
    const { result, begin } = start();
    await expect(result).resolves.toBe('job-1');
    expect(begin).toHaveBeenCalledWith(false);
  });

  it('shows the notice for heavy work and starts it confirmed on Continue', async () => {
    api.estimateAi.mockResolvedValue(estimate());
    render(<Harness />);
    const user = userEvent.setup();
    const { result, begin } = start();
    await screen.findByRole('dialog', { hidden: true });
    await user.click(button('Continue'));
    await expect(result).resolves.toBe('job-1');
    expect(begin).toHaveBeenCalledWith(true);
    expect(api.muteAiReminder).not.toHaveBeenCalled();
  });

  it("saves 'don't remind me' before starting, and warns if that fails", async () => {
    api.estimateAi.mockResolvedValue(estimate());
    api.muteAiReminder.mockRejectedValue(new Error('offline'));
    render(<Harness />);
    const user = userEvent.setup();
    const { result } = start();
    await screen.findByRole('dialog', { hidden: true });
    await user.click(within(dialog()).getByRole('checkbox', { hidden: true }));
    await user.click(button('Continue'));
    await expect(result).resolves.toBe('job-1');
    expect(api.muteAiReminder).toHaveBeenCalledWith('business-1', 'content.website');
    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Your choice was not saved' }),
    );
  });

  it('starts nothing when the user cancels', async () => {
    api.estimateAi.mockResolvedValue(estimate());
    render(<Harness />);
    const user = userEvent.setup();
    const { result, begin } = start();
    await screen.findByRole('dialog', { hidden: true });
    await user.click(button('Cancel'));
    await expect(result).resolves.toBeUndefined();
    expect(begin).not.toHaveBeenCalled();
  });

  it('opens the notice from a 428 and sends the request once more, confirmed', async () => {
    api.estimateAi.mockResolvedValue(estimate({ requiresConfirmation: false }));
    render(<Harness />);
    const user = userEvent.setup();
    const begin = vi
      .fn<StartAiTask<string>>()
      .mockRejectedValueOnce(
        new ApiRequestError({
          status: 428,
          code: 'AI_CONFIRM_REQUIRED',
          message: 'Confirm',
          details: { reason: 'confirm_required', estimate: estimate() },
          requestId: null,
        }),
      )
      .mockResolvedValueOnce('job-2');
    let result!: Promise<string | undefined>;
    act(() => {
      result = run({ task: 'content.website', units: 3 }, begin);
    });
    await screen.findByRole('dialog', { hidden: true });
    await user.click(button('Continue'));
    await expect(result).resolves.toBe('job-2');
    expect(begin.mock.calls).toEqual([[false], [true]]);
  });
});
