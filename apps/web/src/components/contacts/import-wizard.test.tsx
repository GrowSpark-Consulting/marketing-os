import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { IMPORT_CONSENT_BASES } from './import-adapter';
import type { ConsentBasisOption, ImportField, ImportPreview, ImportRun } from './import-model';
import { ImportWizard, type ImportPreviewState, type ImportWizardProps } from './import-wizard';

// Test fixtures only (UI types); the real shapes come from Developer A's import contract.
const FIELDS: ImportField[] = [
  { id: 'name', label: 'Name' },
  { id: 'phone', label: 'Phone', identifies: true },
  { id: 'email', label: 'Email', identifies: true },
];

const PREVIEW: ImportPreview = {
  fileName: 'leads.csv',
  columns: [
    { index: 0, header: 'Full name' },
    { index: 1, header: 'Mobile' },
  ],
  rows: [
    ['Asha Raman', '98400 00001'],
    ['Vikram', '98400 00002'],
  ],
  totalRows: 1250,
  suggestedMapping: { 0: 'name', 1: 'phone' },
};

const BASES: ConsentBasisOption[] = [
  { id: 'form', label: 'They signed up on a form' },
  { id: 'none', label: 'No consent', noConsent: true },
];

const MATCH = {
  matchRules: [
    { id: 'fill_empty', label: 'Fill in missing details', description: 'Keep what you have.' },
    { id: 'skip', label: 'Skip them', description: 'Left exactly as they are.' },
  ],
  matchRule: 'fill_empty',
  onMatchRuleChange: () => undefined,
};

function renderWizard(props: Partial<ImportWizardProps> = {}) {
  const callbacks = {
    onUpload: vi.fn(() => Promise.resolve()),
    onStart: vi.fn(() => Promise.resolve()),
    onStartOver: vi.fn(),
    onDownloadErrors: vi.fn(() => Promise.resolve()),
  };
  const ready: ImportPreviewState = { status: 'ready', preview: PREVIEW };
  const view = render(
    <ImportWizard
      formats={[{ label: 'CSV', extension: '.csv', mimeType: 'text/csv' }]}
      maxBytes={20 * 1024 * 1024}
      locale="en-IN"
      preview={ready}
      fields={FIELDS}
      consentChannels={['whatsapp', 'email']}
      consentBases={BASES}
      businessName="Asha Dental"
      run={{ status: 'idle' }}
      canImport
      {...MATCH}
      {...callbacks}
      {...props}
    />,
  );
  return { ...callbacks, ...view };
}

const continueButton = () => screen.getByRole('button', { name: 'Continue' });
const currentStep = () =>
  within(screen.getByRole('list', { name: 'Import steps' }))
    .getAllByRole('listitem')
    .find((item) => item.getAttribute('aria-current') === 'step')?.textContent;

async function chooseConsent(user: ReturnType<typeof userEvent.setup>) {
  const [whatsapp, email] = screen.getAllByRole('group');
  if (!whatsapp || !email) throw new Error('consent groups missing');
  await user.click(within(whatsapp).getByRole('radio', { name: 'They signed up on a form' }));
  await user.click(within(email).getByRole('radio', { name: 'No consent' }));
}

describe('ImportWizard', () => {
  it('starts with the upload step', () => {
    renderWizard({ preview: { status: 'none' } });
    expect(currentStep()).toContain('Upload');
    expect(screen.getByLabelText('Choose a contacts file')).toBeTruthy();
    expect(screen.getByText('Upload a contacts file')).toBeTruthy();
  });

  it('shows the server reading the file, then a failure in plain words', () => {
    const { rerender } = renderWizard({ preview: { status: 'reading', fileName: 'big.xlsx' } });
    expect(screen.getByRole('status').textContent).toContain('Reading big.xlsx…');
    rerender(
      <ImportWizard
        formats={[]}
        maxBytes={1}
        locale="en-IN"
        preview={{ status: 'failed', message: 'The file has no header row.' }}
        fields={FIELDS}
        consentChannels={[]}
        consentBases={[]}
        businessName="Asha Dental"
        run={{ status: 'idle' }}
        canImport
        {...MATCH}
        onUpload={vi.fn()}
        onStart={vi.fn()}
        onStartOver={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('The file has no header row.');
  });

  it('shows each column with samples and the suggested field', () => {
    renderWizard();
    expect(currentStep()).toContain('Columns');
    expect(screen.getByText(/1,250 rows/)).toBeTruthy();
    expect(screen.getByText('98400 00001, 98400 00002')).toBeTruthy();
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Import Mobile as' }).value,
    ).toBe('phone');
  });

  it('refuses a field chosen twice, and a mapping with no phone or email', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Import Full name as' }),
      'phone',
    );
    await user.click(continueButton());
    expect(screen.getByRole('alert').textContent).toContain(
      'Phone is chosen for more than one column',
    );
    expect(screen.getAllByText('Chosen twice')).toHaveLength(2);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Import Full name as' }), 'name');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Import Mobile as' }), '');
    await user.click(continueButton());
    expect(screen.getByRole('alert').textContent).toContain('Choose a phone or email column');
    expect(currentStep()).toContain('Columns');
  });

  it('needs an explicit consent answer for every channel; nothing is preselected', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(continueButton());
    expect(currentStep()).toContain('Consent');
    expect(screen.getAllByRole<HTMLInputElement>('radio').some((radio) => radio.checked)).toBe(
      false,
    );
    // No error before the user has tried to continue from this step.
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(continueButton());
    expect(screen.getByRole('alert').textContent).toBe('Choose an answer for WhatsApp and Email.');
  });

  it('summarises, warns about no consent, and starts the import once', async () => {
    const user = userEvent.setup();
    let resolve: () => void = () => undefined;
    const onStart = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderWizard({ onStart });
    await user.click(continueButton());
    await chooseConsent(user);
    await user.click(continueButton());

    expect(screen.getByText('Full name → Name, Mobile → Phone')).toBeTruthy();
    expect(screen.getByText('Cannot be messaged')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Import 1,250 rows' }));
    const starting = screen.getByRole<HTMLButtonElement>('button', { name: 'Starting…' });
    expect(starting.disabled).toBe(true);
    await user.click(starting);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith(
      { 0: 'name', 1: 'phone' },
      { whatsapp: 'form', email: 'none' },
      {},
    );
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
  });

  it('asks how and when they agreed when the basis needs it', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn(() => Promise.resolve());
    renderWizard({
      onStart,
      consentBases: [
        { id: 'consented', label: 'Yes, they agreed', needsNote: true },
        { id: 'unknown', label: 'No / not sure', noConsent: true },
      ],
    });
    await user.click(continueButton());
    const whatsapp = screen.getByRole('group', { name: 'WhatsApp' });
    await user.click(within(whatsapp).getByLabelText('Yes, they agreed'));
    await user.click(
      within(screen.getByRole('group', { name: 'Email' })).getByLabelText('No / not sure'),
    );
    await user.click(continueButton());
    expect(screen.getByRole('alert').textContent).toBe(
      'Say how and when they agreed for WhatsApp.',
    );

    await user.type(
      within(whatsapp).getByLabelText('How and when did they agree?'),
      'Paper form at the clinic',
    );
    await user.click(continueButton());
    expect(screen.getByText('“Paper form at the clinic”')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Import 1,250 rows' }));
    expect(onStart).toHaveBeenCalledWith(
      { 0: 'name', 1: 'phone' },
      { whatsapp: 'consented', email: 'unknown' },
      { whatsapp: 'Paper form at the clinic' },
    );
  });

  it('asks the approved question and shows, under “Yes”, the statement kept as proof', async () => {
    const user = userEvent.setup();
    renderWizard({ consentBases: IMPORT_CONSENT_BASES });
    await user.click(continueButton());
    expect(
      screen.getByRole('heading', {
        name: 'Have these contacts agreed to receive messages from your business?',
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/^I confirm these contacts agreed/)).toBeNull();

    const whatsapp = within(screen.getByRole('group', { name: 'WhatsApp' }));
    const email = within(screen.getByRole('group', { name: 'Email' }));
    const yes = whatsapp.getByRole('radio', { name: /^Yes, they agreed/ });
    await user.click(yes);
    await user.click(email.getByRole('radio', { name: /^No \/ not sure/ }));
    const statement = whatsapp.getByText(
      'I confirm these contacts agreed to receive WhatsApp messages from Asha Dental, and I can provide proof on request.',
    );
    // Read out with the answer it belongs to.
    expect(yes.getAttribute('aria-describedby')).toBe(statement.id);
    expect(email.queryByText(/^I confirm/)).toBeNull();

    await user.click(email.getByRole('radio', { name: /^Yes, they agreed/ }));
    expect(email.getByText(/agreed to receive emails from Asha Dental/)).toBeTruthy();
    await user.click(whatsapp.getByRole('radio', { name: /^No \/ not sure/ }));
    expect(whatsapp.queryByText(/^I confirm/)).toBeNull();
  });

  it('asks how and when they agreed under “Yes”, before the other answer', async () => {
    const user = userEvent.setup();
    renderWizard({ consentBases: IMPORT_CONSENT_BASES });
    await user.click(continueButton());
    const whatsapp = within(screen.getByRole('group', { name: 'WhatsApp' }));
    await user.click(whatsapp.getByRole('radio', { name: /^Yes, they agreed/ }));
    const note = whatsapp.getByLabelText('How and when did they agree?');
    const follows = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(whatsapp.getByText(/^I confirm these contacts agreed/), note)).toBe(true);
    expect(follows(note, whatsapp.getByRole('radio', { name: /^No \/ not sure/ }))).toBe(true);
  });

  it('keeps the choices when going back', async () => {
    const user = userEvent.setup();
    renderWizard();
    await user.click(continueButton());
    await chooseConsent(user);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(continueButton());
    expect(
      screen.getAllByRole<HTMLInputElement>('radio').filter((radio) => radio.checked),
    ).toHaveLength(2);
  });

  it('shows a failure to start and allows another try', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('x'));
    renderWizard({ onStart });
    await user.click(continueButton());
    await chooseConsent(user);
    await user.click(continueButton());
    await user.click(screen.getByRole('button', { name: 'Import 1,250 rows' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Import 1,250 rows' }).disabled,
    ).toBe(false);
  });

  it('shows progress only as the server reports it', () => {
    const { rerender } = renderWizard({ run: { status: 'running', state: 'running' } });
    expect(screen.getByRole('status').textContent).not.toMatch(/\d/);
    expect(screen.queryByRole('progressbar')).toBeNull();

    const running: ImportRun = { status: 'running', state: 'running', processedRows: 500 };
    rerender(
      <ImportWizard
        formats={[]}
        maxBytes={1}
        locale="en-IN"
        preview={{ status: 'ready', preview: PREVIEW }}
        fields={FIELDS}
        consentChannels={[]}
        consentBases={[]}
        businessName="Asha Dental"
        run={running}
        canImport
        {...MATCH}
        onUpload={vi.fn()}
        onStart={vi.fn()}
        onStartOver={vi.fn()}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('500 rows done so far');
  });

  it('reports the result and offers the error report when rows failed', async () => {
    const user = userEvent.setup();
    const { onDownloadErrors, onStartOver } = renderWizard({
      run: {
        status: 'completed',
        report: { totalRows: 1250, created: 1100, updated: 120, failed: 30, duplicates: 12 },
      },
    });
    expect(screen.getByRole('status').textContent).toContain('Import finished');
    expect(screen.getByText('New contacts').nextSibling?.textContent).toBe('1,100');
    expect(screen.getByText('Rows not imported').nextSibling?.textContent).toBe('30');
    await user.click(screen.getByRole('button', { name: 'Download error report' }));
    expect(onDownloadErrors).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Import another file' }));
    expect(onStartOver).toHaveBeenCalledTimes(1);
  });

  it('has no error report button when the server made no report', () => {
    renderWizard({
      onDownloadErrors: undefined,
      run: {
        status: 'completed',
        report: { totalRows: 2, created: 2, updated: 0, failed: 0, duplicates: 0 },
      },
    });
    expect(screen.queryByRole('button', { name: 'Download error report' })).toBeNull();
  });

  it('says why a field was suggested, asks to check an unsure one, and how the file was read', async () => {
    const user = userEvent.setup();
    renderWizard({
      preview: {
        status: 'ready',
        preview: {
          ...PREVIEW,
          readAs: 'Read as CSV (UTF-8, separated by semicolons).',
          suggestionNotes: {
            0: { unsure: true, reason: 'The values look like names' },
            1: { unsure: false, reason: 'The column is called “Mobile”' },
          },
        },
      },
    });
    expect(screen.getByText('Read as CSV (UTF-8, separated by semicolons).')).toBeTruthy();
    expect(screen.getAllByText('Please check')).toHaveLength(1);
    expect(screen.getByText('The column is called “Mobile”')).toBeTruthy();
    // The note is about the suggestion: it goes with another choice.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Import Full name as' }), '');
    expect(screen.queryByText('Please check')).toBeNull();
  });

  it('asks what to do with contacts you already have before importing', async () => {
    const user = userEvent.setup();
    const onMatchRuleChange = vi.fn();
    renderWizard({ onMatchRuleChange });
    await user.click(continueButton());
    await chooseConsent(user);
    await user.click(continueButton());
    const rules = screen.getByRole('group', { name: /already have a contact/ });
    const fill = within(rules).getByRole<HTMLInputElement>('radio', { name: /Fill in missing/ });
    expect(fill.checked).toBe(true);
    await user.click(within(rules).getByRole('radio', { name: /Skip them/ }));
    expect(onMatchRuleChange).toHaveBeenCalledWith('skip');
    expect(screen.getByText(/not treated as new leads/)).toBeTruthy();
  });

  it('shows what a stopped import did, with its error report', () => {
    renderWizard({
      run: {
        status: 'stopped',
        message: 'The import was stopped after 500 rows.',
        report: {
          totalRows: 1250,
          created: 480,
          updated: 0,
          failed: 5,
          duplicates: 0,
          skipped: 15,
        },
      },
    });
    expect(screen.getByRole('status').textContent).toContain('stopped after 500 rows');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('New contacts').nextSibling?.textContent).toBe('480');
    expect(screen.getByText('Existing contacts left as they are').nextSibling?.textContent).toBe(
      '15',
    );
    expect(screen.getByRole('button', { name: 'Download error report' })).toBeTruthy();
  });

  it('says a stop was asked for and does not offer it again', () => {
    renderWizard({
      onCancelImport: vi.fn(),
      run: {
        status: 'running',
        state: 'running',
        processedRows: 500,
        totalRows: 1250,
        stopping: true,
      },
    });
    expect(screen.getByRole('status').textContent).toMatch(/Stopping.*500 of 1,250 rows done/);
    expect(screen.queryByRole('button', { name: 'Stop import' })).toBeNull();
  });

  it('is not offered to a Viewer', () => {
    renderWizard({ canImport: false });
    expect(screen.queryByLabelText('Choose a contacts file')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText(/Ask an Owner, Admin or Editor/)).toBeTruthy();
  });
});

describe('ImportWizard: stopping a running import', () => {
  it('stops after a confirmation that says imported contacts stay', async () => {
    const user = userEvent.setup();
    const onCancelImport = vi.fn(() => Promise.resolve());
    renderWizard({ run: { status: 'running', state: 'running' }, onCancelImport });
    await user.click(screen.getByRole('button', { name: 'Stop import' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Contacts already imported stay in your list.');
    expect(onCancelImport).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Stop import' }));
    expect(onCancelImport).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open with the server’s error', async () => {
    const user = userEvent.setup();
    renderWizard({
      run: { status: 'running', state: 'running' },
      onCancelImport: vi.fn(() => Promise.reject(new Error('Already finished'))),
    });
    await user.click(screen.getByRole('button', { name: 'Stop import' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Stop import' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
  });

  it('offers no Stop to members who cannot import', () => {
    renderWizard({
      run: { status: 'running', state: 'running' },
      onCancelImport: vi.fn(() => Promise.resolve()),
      canImport: false,
    });
    expect(screen.queryByRole('button', { name: 'Stop import' })).toBeNull();
  });
});
