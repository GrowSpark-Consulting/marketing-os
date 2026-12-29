import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ContactDetail, type ContactDetailProps } from './contact-detail';
import { BUSINESS, DEFINITIONS, PRIYA_DETAIL } from './test-fixtures';

function renderDetail(props: Partial<ContactDetailProps> = {}) {
  const handlers = {
    onUpdateDetails: vi.fn(),
    onChangeLeadStatus: vi.fn(),
    onAddTag: vi.fn(),
    onRemoveTag: vi.fn(),
    onSaveCustomFields: vi.fn(),
    onDelete: vi.fn(),
  };
  render(
    <ContactDetail
      state={{ status: 'success', contact: PRIYA_DETAIL }}
      business={BUSINESS}
      customFieldDefinitions={DEFINITIONS}
      canEdit
      canDelete
      backHref="/b/biz/contacts"
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

function card(title: string) {
  return within(screen.getByRole('heading', { name: title }).closest('section') as HTMLElement);
}

describe('ContactDetail', () => {
  it('lists the answers of a form on the timeline', () => {
    renderDetail({
      state: {
        status: 'success',
        contact: {
          ...PRIYA_DETAIL,
          timeline: [
            {
              id: 'form-1',
              kind: 'form',
              summary: 'Sent the form “Book a visit”',
              detail: 'On the page /implants',
              answers: [{ question: 'When?', answer: 'Morning' }],
              occurredAt: '2026-12-20T05:00:00.000Z',
            },
          ],
        },
      },
    });
    const timeline = card('Timeline');
    expect(timeline.getByText('On the page /implants')).toBeTruthy();
    expect(timeline.getByRole('term').textContent).toBe('When?');
    expect(timeline.getByRole('definition').textContent).toBe('Morning');
  });

  it('shows details, consent and the timeline', () => {
    renderDetail();
    expect(screen.getByRole('heading', { level: 1, name: 'Priya Sharma' })).toBeTruthy();
    expect(screen.getByText('+919876543210')).toBeTruthy();

    const whatsapp = screen.getByRole('listitem', { name: 'WhatsApp consent' });
    expect(within(whatsapp).getByText('Consent given')).toBeTruthy();
    expect(within(whatsapp).getByText('“Yes, send me updates on WhatsApp”')).toBeTruthy();
    expect(within(whatsapp).getByText('203.0.113.7')).toBeTruthy();
    const email = screen.getByRole('listitem', { name: 'Email consent' });
    expect(within(email).getByText('No consent recorded')).toBeTruthy();

    const timeline = card('Timeline');
    expect(timeline.getByText('Lead status changed to Customer')).toBeTruthy();
    expect(timeline.getByText('Winter offer campaign')).toBeTruthy();
  });

  it('changes the lead status to Customer only with a value', async () => {
    const user = userEvent.setup();
    const { onChangeLeadStatus } = renderDetail({
      state: {
        status: 'success',
        contact: { ...PRIYA_DETAIL, leadStatus: 'contacted', customerValue: null },
      },
    });
    const status = card('Lead status');
    await user.selectOptions(status.getByRole('combobox', { name: 'Lead status' }), 'customer');
    await user.click(status.getByRole('button', { name: 'Save status' }));
    expect(status.getByText('Enter the customer value.')).toBeTruthy();
    expect(onChangeLeadStatus).not.toHaveBeenCalled();

    await user.type(status.getByLabelText(/Customer value/), '40000');
    await user.click(status.getByRole('button', { name: 'Save status' }));
    expect(onChangeLeadStatus).toHaveBeenCalledWith({
      status: 'customer',
      customerValue: { amountMinor: 4000000, currency: 'INR' },
    });
  });

  it('saves a lead status change once even on a double click', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const onChangeLeadStatus = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderDetail({ onChangeLeadStatus });
    const status = card('Lead status');
    await user.selectOptions(status.getByRole('combobox', { name: 'Lead status' }), 'lost');
    await user.dblClick(status.getByRole('button', { name: 'Save status' }));
    expect(onChangeLeadStatus).toHaveBeenCalledOnce();
    finish();
  });

  it('shows a failed save as a message', async () => {
    const user = userEvent.setup();
    renderDetail({ onChangeLeadStatus: vi.fn().mockRejectedValue(new Error('Network down')) });
    const status = card('Lead status');
    await user.selectOptions(status.getByRole('combobox', { name: 'Lead status' }), 'lost');
    await user.click(status.getByRole('button', { name: 'Save status' }));
    expect(await status.findByRole('alert')).toBeTruthy();
  });

  it('adds and removes tags, refusing a tag the contact already has', async () => {
    const user = userEvent.setup();
    const { onAddTag, onRemoveTag } = renderDetail();
    const tags = card('Tags');
    await user.type(tags.getByRole('textbox', { name: 'Add a tag' }), 'VIP');
    await user.click(tags.getByRole('button', { name: 'Add' }));
    expect(tags.getByText('This contact already has that tag.')).toBeTruthy();

    await user.clear(tags.getByRole('textbox', { name: 'Add a tag' }));
    await user.type(tags.getByRole('textbox', { name: 'Add a tag' }), ' wholesale ');
    await user.click(tags.getByRole('button', { name: 'Add' }));
    expect(onAddTag).toHaveBeenCalledWith('wholesale');

    await user.click(tags.getByRole('button', { name: 'Remove vip' }));
    expect(onRemoveTag).toHaveBeenCalledWith('vip');
  });

  it('edits custom fields and sends only the changed ones', async () => {
    const user = userEvent.setup();
    const { onSaveCustomFields } = renderDetail();
    const fields = card('Custom fields');
    expect(fields.getByText('High')).toBeTruthy();
    await user.click(fields.getByRole('button', { name: 'Edit fields' }));
    await user.clear(fields.getByRole('textbox', { name: 'Visits' }));
    await user.type(fields.getByRole('textbox', { name: 'Visits' }), 'many');
    await user.click(fields.getByRole('button', { name: 'Save fields' }));
    expect(fields.getByText('Enter a number.')).toBeTruthy();

    await user.clear(fields.getByRole('textbox', { name: 'Visits' }));
    await user.type(fields.getByRole('textbox', { name: 'Visits' }), '4');
    await user.click(fields.getByRole('button', { name: 'Save fields' }));
    expect(onSaveCustomFields).toHaveBeenCalledWith({ 'f-visits': 4 });
  });

  it('is read-only for Viewers', () => {
    renderDetail({ canEdit: false, canDelete: false });
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit fields' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Add a tag' })).toBeNull();
    expect(card('Lead status').getByText('₹25,000.00')).toBeTruthy();
  });

  it('deletes only after confirmation', async () => {
    const user = userEvent.setup();
    const { onDelete } = renderDetail();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete contact' }));
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it('edits details and shows server field errors', async () => {
    const user = userEvent.setup();
    const onUpdateDetails = vi.fn().mockResolvedValue({ phone: 'This number is not valid.' });
    renderDetail({ onUpdateDetails });
    await user.click(screen.getByRole('button', { name: 'Edit details' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.clear(dialog.getByRole('textbox', { name: 'City' }));
    await user.type(dialog.getByRole('textbox', { name: 'City' }), 'Mumbai');
    await user.click(dialog.getByRole('button', { name: 'Save contact' }));
    expect(onUpdateDetails).toHaveBeenCalledWith({
      name: 'Priya Sharma',
      phone: '+919876543210',
      email: 'priya@example.com',
      city: 'Mumbai',
    });
    expect(await dialog.findByText('This number is not valid.')).toBeTruthy();
  });

  it('shows not found without hinting the contact exists elsewhere', () => {
    renderDetail({ state: { status: 'not_found' } });
    expect(screen.getByText('Contact not found')).toBeTruthy();
  });
  it('records consent by hand only with how and when', async () => {
    const user = userEvent.setup();
    const onRecordConsent = vi.fn();
    renderDetail({ onRecordConsent });
    const consent = card('Consent');
    await user.click(consent.getByRole('button', { name: 'Record consent' }));
    await user.selectOptions(consent.getByRole('combobox', { name: 'Channel' }), 'email');
    await user.click(consent.getByRole('button', { name: 'Save' }));
    expect(consent.getByText(/Say how and when/)).toBeTruthy();
    expect(onRecordConsent).not.toHaveBeenCalled();

    await user.type(consent.getByLabelText(/How and when/), 'Agreed on a call, 18 Dec');
    await user.click(consent.getByRole('button', { name: 'Save' }));
    expect(onRecordConsent).toHaveBeenCalledWith({
      channel: 'email',
      status: 'granted',
      wording: 'Agreed on a call, 18 Dec',
    });
    // The form closes once saved; the record shows when the parent passes the new contact.
    expect(consent.getByRole('button', { name: 'Record consent' })).toBeTruthy();
  });

  it('adds a note and keeps the text when it fails', async () => {
    const user = userEvent.setup();
    const onAddNote = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValue(undefined);
    renderDetail({ onAddNote });
    const timeline = card('Timeline');
    await user.type(timeline.getByLabelText('Add a note'), 'Prefers evening calls.');
    await user.click(timeline.getByRole('button', { name: 'Add note' }));
    expect(await timeline.findByText(/Network down|went wrong/)).toBeTruthy();
    expect(timeline.getByLabelText<HTMLTextAreaElement>('Add a note').value).toBe(
      'Prefers evening calls.',
    );
    await user.click(timeline.getByRole('button', { name: 'Add note' }));
    expect(onAddNote).toHaveBeenLastCalledWith('Prefers evening calls.');
    expect(timeline.getByLabelText<HTMLTextAreaElement>('Add a note').value).toBe('');
  });

  it('offers neither form to a Viewer', () => {
    renderDetail({ canEdit: false, onRecordConsent: vi.fn(), onAddNote: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Record consent' })).toBeNull();
    expect(screen.queryByLabelText('Add a note')).toBeNull();
  });
});
