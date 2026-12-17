import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { MetaCallback } from './meta-callback';
import { readMetaCallback } from './meta-model';

// Test values only.
const CODE = 'test-code-123';
const STATE = 'test-state-456';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('MetaCallback', () => {
  it('sends the code and state once, even in StrictMode, and confirms only after the API', async () => {
    const pending = deferred();
    const onComplete = vi.fn(() => pending.promise);
    const { container } = render(
      <StrictMode>
        <MetaCallback
          params={readMetaCallback(`?code=${CODE}&state=${STATE}`)}
          onComplete={onComplete}
          onBack={vi.fn()}
        />
      </StrictMode>,
    );
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onComplete).toHaveBeenCalledWith(CODE, STATE);
    expect(screen.getByRole('status').textContent).toContain('Finishing the connection');
    expect(screen.queryByText(/Facebook is connected/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();

    pending.resolve();
    expect((await screen.findByText(/Facebook is connected/)).getAttribute('role')).toBe('status');
    // The code and state are never shown.
    expect(container.innerHTML).not.toContain(CODE);
    expect(container.innerHTML).not.toContain(STATE);
  });

  it('says the connection was not saved when the API refuses, and offers to start again', async () => {
    const user = userEvent.setup();
    const onStartAgain = vi.fn();
    const { container } = render(
      <MetaCallback
        params={readMetaCallback(`?code=${CODE}&state=${STATE}`)}
        onComplete={() =>
          Promise.reject(
            new ApiRequestError({
              status: 400,
              code: 'VALIDATION_ERROR',
              message: 'This link has expired. Start again.',
              requestId: 'r1',
            }),
          )
        }
        onBack={vi.fn()}
        onStartAgain={onStartAgain}
      />,
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The connection was not saved.',
    );
    await user.click(screen.getByRole('button', { name: 'Try connecting again' }));
    expect(onStartAgain).toHaveBeenCalledOnce();
    expect(container.innerHTML).not.toContain(CODE);
  });

  it('sends nothing when the user cancelled on Facebook', async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn(() => Promise.resolve());
    const onBack = vi.fn();
    render(
      <MetaCallback
        params={readMetaCallback('?error=access_denied&error_reason=user_denied')}
        onComplete={onComplete}
        onBack={onBack}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('nothing was connected');
    expect(onComplete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Back to Connected accounts' }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('never shows error text taken from the link', () => {
    const { container } = render(
      <MetaCallback
        params={readMetaCallback('?error=server_error&error_description=Call+0000+to+verify')}
        onComplete={vi.fn(() => Promise.resolve())}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Facebook did not connect');
    expect(container.textContent).not.toContain('Call 0000');
  });

  it('sends nothing when the code or state is missing', () => {
    const onComplete = vi.fn(() => Promise.resolve());
    render(
      <MetaCallback
        params={readMetaCallback('?code=only')}
        onComplete={onComplete}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('nothing was connected');
    expect(onComplete).not.toHaveBeenCalled();
  });
});
