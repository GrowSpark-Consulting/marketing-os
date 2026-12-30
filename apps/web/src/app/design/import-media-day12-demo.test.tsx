import { IMPORT_CONSENT_OPTIONS, IMPORT_CONSENT_QUESTION } from '@marketing-os/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ImportMediaDay12Demo } from './import-media-day12-demo';

// The upload and the reading are simulated with real timers.
vi.setConfig({ testTimeout: 20_000 });

it('shows the approved consent question and answers, marked as sample data, without the API', async () => {
  const user = userEvent.setup({ delay: null });
  const fetched = vi.spyOn(globalThis, 'fetch');
  render(<ImportMediaDay12Demo />);
  expect(screen.getByText(/Sample data: simulated in this page/)).toBeTruthy();
  await user.upload(
    screen.getByLabelText('Choose a contacts file'),
    new File(['Name,Phone\n'], 'patients.csv', { type: 'text/csv' }),
  );
  await screen.findByText('Match the columns', {}, { timeout: 10_000 });
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByRole('heading', { name: IMPORT_CONSENT_QUESTION })).toBeTruthy();
  const whatsapp = within(screen.getByRole('group', { name: 'WhatsApp' }));
  expect(whatsapp.getAllByRole('radio')).toHaveLength(IMPORT_CONSENT_OPTIONS.length);
  for (const { label } of IMPORT_CONSENT_OPTIONS) {
    expect(whatsapp.getByLabelText(label)).toBeTruthy();
  }
  expect(fetched).not.toHaveBeenCalled();
  fetched.mockRestore();
});
