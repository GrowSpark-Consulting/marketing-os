import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ContactExport, type ContactExportProps, type ExportState } from './contact-export';

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' };

function renderExport(props: Partial<ContactExportProps> = {}) {
  const callbacks = { onExport: vi.fn(() => Promise.resolve()), onReset: vi.fn() };
  const view = render(
    <ContactExport
      canExport
      filterSummary={null}
      state={{ status: 'idle' }}
      business={BUSINESS}
      {...callbacks}
      {...props}
    />,
  );
  return { ...callbacks, ...view };
}

const rerenderWith = (
  rerender: (ui: React.ReactElement) => void,
  state: ExportState,
  callbacks: Pick<ContactExportProps, 'onExport' | 'onReset'>,
) => {
  rerender(
    <ContactExport
      canExport
      filterSummary={null}
      state={state}
      business={BUSINESS}
      {...callbacks}
    />,
  );
};

describe('ContactExport', () => {
  it('is hidden below Admin', () => {
    renderExport({ canExport: false });
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
  });

  it('says what the file will hold and exports the chosen kind once', async () => {
    const user = userEvent.setup();
    let resolve: () => void = () => undefined;
    const onExport = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderExport({ onExport, filterSummary: '2 filters applied' });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(screen.getByText(/the list as filtered now \(2 filters applied\)/)).toBeTruthy();
    expect(screen.getByText(/recorded in the activity log/)).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: /Leads only/ }));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('button', { name: 'Starting…' }));
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport).toHaveBeenCalledWith('leads');
    resolve();
  });

  it('offers the signed link with its expiry, then resets on close', async () => {
    const user = userEvent.setup();
    const { rerender, onExport, onReset } = renderExport();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    rerenderWith(rerender, { status: 'running' }, { onExport, onReset });
    expect(screen.getByText('Preparing your file…')).toBeTruthy();

    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
    rerenderWith(
      rerender,
      {
        status: 'ready',
        url: 'https://files.example/x.csv?sig=1',
        expiresAt,
        fileName: 'contacts.csv',
      },
      { onExport, onReset },
    );
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'Download contacts.csv' });
    expect(link.getAttribute('href')).toBe('https://files.example/x.csv?sig=1');
    expect(screen.getByText(/The link works until/)).toBeTruthy();

    // The footer's Close (the dialog's × button has the same name).
    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    const footerClose = closeButtons[closeButtons.length - 1];
    if (!footerClose) throw new Error('Close button missing');
    await user.click(footerClose);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('does not offer a link that has expired', async () => {
    const user = userEvent.setup();
    const { rerender, onExport, onReset } = renderExport();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    rerenderWith(
      rerender,
      {
        status: 'ready',
        url: 'https://files.example/x.csv',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
        fileName: 'contacts.csv',
      },
      { onExport, onReset },
    );
    expect((await screen.findByRole('alert')).textContent).toContain('expired');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows a failed export', async () => {
    const user = userEvent.setup();
    const { rerender, onExport, onReset } = renderExport();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    rerenderWith(
      rerender,
      { status: 'failed', message: 'The export failed.' },
      { onExport, onReset },
    );
    expect(screen.getByRole('alert').textContent).toBe('The export failed.');
  });
});
