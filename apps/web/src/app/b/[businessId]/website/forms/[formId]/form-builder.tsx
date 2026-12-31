'use client';

/**
 * One website form (Week 4 plan day 27; contracts modules/website/forms.ts): its questions and where each answer goes on
 * the contact, one consent box per channel with our approved wording, the message after sending and "Continue on
 * WhatsApp". Changes reach visitors at the next publish of the sites that show it. Below: its submissions.
 */
import { useAuth } from '@clerk/nextjs';
import {
  FORM_CONSENT_CHANNELS,
  FORM_FIELD_TYPES,
  FORM_LIMITS,
  formConsentText,
  hasPermission,
  type ConsentChannel,
  type Form,
  type FormField,
  type FormFieldType,
  type FormSubmission,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextAreaField,
  TextField,
  useToast,
} from '@/components/ui';
import { isDraftChanged, websiteErrorText } from '@/components/website/website-errors';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';

/** What the builder edits: the form without what the server works out. */
export interface FormDraft {
  name: string;
  fields: FormField[];
  consentChannels: ConsentChannel[];
  submitLabel: string;
  successMessage: string;
  continueOnWhatsapp: { message: string } | null;
}

export const FIELD_TYPE_LABELS: Readonly<Record<FormFieldType, string>> = {
  text: 'Short answer',
  long_text: 'Long answer',
  phone: 'Phone number',
  email: 'Email address',
  number: 'Number',
  choice: 'Choose one',
  date: 'Date',
};

/** Where an answer goes on the contact. Custom contact fields come later; until then their answers stay on the timeline. */
const TARGETS = [
  { value: 'none', label: 'Only in the timeline' },
  { value: 'name', label: 'Contact name' },
  { value: 'phone', label: 'Contact phone' },
  { value: 'email', label: 'Contact email' },
  { value: 'city', label: 'Contact city' },
] as const;
type Target = (typeof TARGETS)[number]['value'];

const CHANNEL_LABELS: Readonly<Record<ConsentChannel, string>> = {
  whatsapp: 'Ask for consent to send WhatsApp messages',
  email: 'Ask for consent to send emails',
};

export function draftOf(form: Form): FormDraft {
  return {
    name: form.name,
    fields: form.fields.map((f) => ({ ...f })),
    consentChannels: form.consents.map((c) => c.channel),
    submitLabel: form.submitLabel,
    successMessage: form.successMessage,
    continueOnWhatsapp: form.continueOnWhatsapp,
  };
}

/** A key for a new question: from its label, unique in the form, as the contract allows. */
export function newFieldId(label: string, taken: readonly string[]): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+/, '')
      .replace(/_+$/, '')
      .slice(0, 30) || 'question';
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}_${String(n)}`;
  return id;
}

/** Problems the server would refuse, said in plain words before saving. */
export function draftProblems(draft: FormDraft): string[] {
  const problems: string[] = [];
  if (draft.name.trim() === '') problems.push('Give the form a name.');
  if (draft.fields.length === 0) problems.push('Add at least one question.');
  if (draft.fields.some((f) => f.label.trim() === '')) problems.push('Every question needs a label.');
  if (
    draft.fields.some(
      (f) => f.type === 'choice' && (f.options ?? []).filter((o) => o.trim() !== '').length === 0,
    )
  ) {
    problems.push('A "Choose one" question needs at least one option.');
  }
  if (!draft.fields.some((f) => f.contactField === 'phone' || f.contactField === 'email')) {
    problems.push('Ask for a phone number or an email address, or no contact can be made.');
  }
  const targets = draft.fields.flatMap((f) => (f.contactField === null ? [] : [f.contactField]));
  if (new Set(targets).size !== targets.length) {
    problems.push('Two questions go to the same contact field.');
  }
  if (draft.successMessage.trim() === '') problems.push('Write the message shown after sending.');
  return problems;
}

/** The draft as the update request sends it: choice options trimmed, empty ones dropped. */
function cleanFields(fields: readonly FormField[]): FormField[] {
  return fields.map((f) => {
    const { options, placeholder, ...rest } = f;
    const kept = (options ?? []).map((o) => o.trim()).filter((o) => o !== '');
    return {
      ...rest,
      label: f.label.trim(),
      ...(f.type === 'choice' ? { options: kept } : {}),
      ...(placeholder === undefined || placeholder.trim() === '' ? {} : { placeholder }),
    };
  });
}

const OUTCOME_BADGES: Readonly<
  Record<FormSubmission['outcome'], { tone: 'success' | 'neutral' | 'warning'; label: string }>
> = {
  created: { tone: 'success', label: 'New contact' },
  matched: { tone: 'success', label: 'Existing contact' },
  no_contact: { tone: 'warning', label: 'No phone or email' },
  spam: { tone: 'neutral', label: 'Spam' },
};

function sourceOf(submission: FormSubmission): string {
  const { source, medium, campaign } = submission.utm;
  const parts = [source, medium, campaign].filter((p): p is string => p !== null);
  return parts.length === 0 ? 'Direct' : parts.join(' · ');
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; form: Form; submissions: FormSubmission[]; nextCursor: string | null };

export function FormBuilder({ formId }: { formId: string }) {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const router = useRouter();
  const toast = useToast();
  const canEdit = hasPermission(business.role, 'drafts.write');

  const [state, setState] = useState<State>({ status: 'loading' });
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [form, submissions] = await Promise.all([
          api.getForm(business.id, formId, signal),
          api.listFormSubmissions(business.id, formId, undefined, signal),
        ]);
        setState({
          status: 'ready',
          form,
          submissions: submissions.data,
          nextCursor: submissions.nextCursor,
        });
        setDraft(draftOf(form));
      } catch (error) {
        if (signal?.aborted === true) return;
        setState({ status: 'error', message: websiteErrorText(error) });
      }
    },
    [api, business.id, formId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(controller.signal);
    })();
    return () => {
      controller.abort();
    };
  }, [load]);

  if (state.status === 'loading' || draft === null) {
    return state.status === 'error' ? (
      <p role="alert" className="text-sm text-danger-fg">
        {state.message}
      </p>
    ) : (
      <Skeleton className="h-48" />
    );
  }
  if (state.status === 'error') {
    return (
      <p role="alert" className="text-sm text-danger-fg">
        {state.message}
      </p>
    );
  }
  const { form } = state;
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(form));

  const setField = (index: number, change: Partial<FormField>) => {
    setDraft({
      ...draft,
      fields: draft.fields.map((f, i) => (i === index ? { ...f, ...change } : f)),
    });
  };
  const moveField = (index: number, by: -1 | 1) => {
    const fields = [...draft.fields];
    const [moved] = fields.splice(index, 1);
    if (moved === undefined) return;
    fields.splice(index + by, 0, moved);
    setDraft({ ...draft, fields });
  };
  const addField = () => {
    const label = 'New question';
    setDraft({
      ...draft,
      fields: [
        ...draft.fields,
        {
          id: newFieldId(label, draft.fields.map((f) => f.id)),
          label,
          type: 'text',
          required: false,
          contactField: null,
        },
      ],
    });
  };
  const toggleChannel = (channel: ConsentChannel, on: boolean) => {
    setDraft({
      ...draft,
      consentChannels: on
        ? FORM_CONSENT_CHANNELS.filter((c) => c === channel || draft.consentChannels.includes(c))
        : draft.consentChannels.filter((c) => c !== channel),
    });
  };

  async function save() {
    if (draft === null || state.status !== 'ready') return;
    const found = draftProblems(draft);
    setProblems(found);
    if (found.length > 0) return;
    setSaving(true);
    try {
      const saved = await api.updateForm(business.id, formId, {
        version: state.form.version,
        name: draft.name.trim(),
        fields: cleanFields(draft.fields),
        consentChannels: draft.consentChannels,
        submitLabel: draft.submitLabel.trim(),
        successMessage: draft.successMessage.trim(),
        continueOnWhatsapp:
          draft.continueOnWhatsapp === null
            ? null
            : { message: draft.continueOnWhatsapp.message.trim() },
      });
      setState({ ...state, form: saved });
      setDraft(draftOf(saved));
      toast.show({
        variant: 'success',
        title:
          saved.usedOn.length === 0
            ? 'Form saved.'
            : 'Form saved. Publish your site to show the change to visitors.',
      });
    } catch (error) {
      if (isDraftChanged(error)) {
        setProblems(['Someone else changed this form. Reload the page to see their changes.']);
      } else {
        setProblems([websiteErrorText(error)]);
      }
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (state.status !== 'ready') return;
    try {
      await api.deleteForm(business.id, formId, state.form.version);
      router.push(`/b/${business.id}/website/forms` as Route);
    } catch (error) {
      setDeleting(false);
      setProblems([websiteErrorText(error)]);
    }
  }

  async function loadMore() {
    if (state.status !== 'ready' || state.nextCursor === null) return;
    try {
      const more = await api.listFormSubmissions(business.id, formId, state.nextCursor);
      setState({
        ...state,
        submissions: [...state.submissions, ...more.data],
        nextCursor: more.nextCursor,
      });
    } catch (error) {
      setProblems([websiteErrorText(error)]);
    }
  }

  const targetOf = (field: FormField): Target =>
    field.contactField === null || field.contactField === 'custom_field' ? 'none' : field.contactField;

  return (
    <div className="space-y-6">
      <PageHeader
        title={form.name}
        description={
          form.usedOn.length === 0
            ? 'Not on a page yet. Add a contact form section to a page to show it.'
            : `On ${form.usedOn.map((u) => u.path).join(', ')}. Changes show after you publish.`
        }
        actions={
          <Link
            href={`/b/${business.id}/website/forms` as Route}
            className="text-sm text-brand-fg underline"
          >
            All forms
          </Link>
        }
      />

      <Card>
        <div className="space-y-4">
          <TextField
            label="Form name"
            hint="Only your team sees it, in contacts and here."
            value={draft.name}
            maxLength={100}
            disabled={!canEdit}
            onChange={(e) => {
              setDraft({ ...draft, name: e.target.value });
            }}
          />

          <h2 className="text-base font-semibold text-fg">Questions</h2>
          <ol className="space-y-4">
            {draft.fields.map((field, index) => (
              <li key={field.id} className="rounded-md border border-border p-3">
                <fieldset className="space-y-3" disabled={!canEdit}>
                  <legend className="sr-only">{`Question ${String(index + 1)}`}</legend>
                  <TextField
                    label={`Question ${String(index + 1)}`}
                    value={field.label}
                    maxLength={200}
                    onChange={(e) => {
                      setField(index, { label: e.target.value });
                    }}
                  />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select
                      label="Answer type"
                      value={field.type}
                      onChange={(e) => {
                        const type = e.target.value as FormFieldType;
                        const { options: _options, ...rest } = field;
                        const next: FormField =
                          type === 'choice'
                            ? { ...rest, type, options: field.options ?? ['Option 1'] }
                            : { ...rest, type };
                        setDraft({
                          ...draft,
                          fields: draft.fields.map((f, i) => (i === index ? next : f)),
                        });
                      }}
                    >
                      {FORM_FIELD_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {FIELD_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label="Save the answer as"
                      value={targetOf(field)}
                      onChange={(e) => {
                        const target = e.target.value as Target;
                        const { customFieldId: _custom, ...rest } = field;
                        setDraft({
                          ...draft,
                          fields: draft.fields.map((f, i) =>
                            i === index ? { ...rest, contactField: target === 'none' ? null : target } : f,
                          ),
                        });
                      }}
                    >
                      {TARGETS.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {field.type === 'choice' ? (
                    <TextAreaField
                      label="Options, one per line"
                      value={(field.options ?? []).join('\n')}
                      rows={3}
                      onChange={(e) => {
                        setField(index, {
                          options: e.target.value.split('\n').slice(0, FORM_LIMITS.choiceOptions),
                        });
                      }}
                    />
                  ) : null}
                  <Checkbox
                    label="Visitors must answer this"
                    checked={field.required}
                    disabled={!canEdit}
                    onChange={(required) => {
                      setField(index, { required });
                    }}
                  />
                  {canEdit ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={index === 0}
                        onClick={() => {
                          moveField(index, -1);
                        }}
                      >
                        Move up
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={index === draft.fields.length - 1}
                        onClick={() => {
                          moveField(index, 1);
                        }}
                      >
                        Move down
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={draft.fields.length === 1}
                        onClick={() => {
                          setDraft({ ...draft, fields: draft.fields.filter((_, i) => i !== index) });
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  ) : null}
                </fieldset>
              </li>
            ))}
          </ol>
          {canEdit ? (
            <Button
              variant="secondary"
              disabled={draft.fields.length >= FORM_LIMITS.fields}
              onClick={addField}
            >
              Add a question
            </Button>
          ) : null}

          <h2 className="text-base font-semibold text-fg">Consent</h2>
          <p className="text-sm text-fg-muted">
            Each box shows on the form unticked. Visitors can send the form without ticking it. The
            wording is fixed, so the consent you record is clear.
          </p>
          {FORM_CONSENT_CHANNELS.map((channel) => (
            <div key={channel} className="space-y-1">
              <Checkbox
                label={CHANNEL_LABELS[channel]}
                checked={draft.consentChannels.includes(channel)}
                disabled={!canEdit}
                onChange={(on) => {
                  toggleChannel(channel, on);
                }}
              />
              {draft.consentChannels.includes(channel) ? (
                <p className="ms-7 text-sm text-fg-muted">
                  Visitors see: “{formConsentText(channel, business.name)}”
                </p>
              ) : null}
            </div>
          ))}

          <h2 className="text-base font-semibold text-fg">After sending</h2>
          <TextField
            label="Button label"
            value={draft.submitLabel}
            maxLength={40}
            disabled={!canEdit}
            onChange={(e) => {
              setDraft({ ...draft, submitLabel: e.target.value });
            }}
          />
          <TextAreaField
            label="Message after sending"
            value={draft.successMessage}
            maxLength={300}
            rows={2}
            disabled={!canEdit}
            onChange={(e) => {
              setDraft({ ...draft, successMessage: e.target.value });
            }}
          />
          <Checkbox
            label="Offer “Continue on WhatsApp” after sending"
            description="Shown only when the site has a WhatsApp number."
            checked={draft.continueOnWhatsapp !== null}
            disabled={!canEdit}
            onChange={(on) => {
              setDraft({
                ...draft,
                continueOnWhatsapp: on ? { message: 'Hi, I just sent the form on your website.' } : null,
              });
            }}
          />
          {draft.continueOnWhatsapp === null ? null : (
            <TextAreaField
              label="WhatsApp message"
              value={draft.continueOnWhatsapp.message}
              maxLength={300}
              rows={2}
              disabled={!canEdit}
              onChange={(e) => {
                setDraft({ ...draft, continueOnWhatsapp: { message: e.target.value } });
              }}
            />
          )}

          {problems.length === 0 ? null : (
            <ul role="alert" className="list-disc ps-5 text-sm text-danger-fg">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={!changed || saving} onClick={() => void save()}>
                {saving ? 'Saving…' : 'Save form'}
              </Button>
              <Button
                variant="secondary"
                disabled={!changed || saving}
                onClick={() => {
                  setDraft(draftOf(form));
                  setProblems([]);
                }}
              >
                Undo changes
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setDeleting(true);
                }}
              >
                Delete form
              </Button>
            </div>
          ) : null}
        </div>
      </Card>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-fg">Submissions</h2>
        {state.submissions.length === 0 ? (
          <EmptyState
            title="No submissions yet"
            description="When visitors send this form on your live site, their answers show here and in Contacts."
          />
        ) : (
          <Table caption="Submissions" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Received</TableHead>
                <TableHead>Answers</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.submissions.map((s) => {
                const badge = OUTCOME_BADGES[s.outcome];
                return (
                  <TableRow key={s.id}>
                    <TableCell>
                      {dateTime.format(new Date(s.createdAt))}
                      <span className="block text-xs text-fg-muted">{s.pagePath}</span>
                    </TableCell>
                    <TableCell>
                      {s.answers.length === 0 ? (
                        <span className="text-fg-muted">Not kept</span>
                      ) : (
                        <dl className="space-y-1">
                          {s.answers.map((a) => (
                            <div key={a.fieldId}>
                              <dt className="text-xs text-fg-muted">{a.label}</dt>
                              <dd>{a.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      {s.consents.length === 0 ? null : (
                        <span className="block text-xs text-fg-muted">
                          Consent: {s.consents.map((c) => (c === 'whatsapp' ? 'WhatsApp' : 'Email')).join(', ')}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{sourceOf(s)}</TableCell>
                    <TableCell>
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                      {s.contactId === null ? null : (
                        <Link
                          href={`/b/${business.id}/contacts/${s.contactId}` as Route}
                          className="block text-sm text-brand-fg underline"
                        >
                          Open contact
                        </Link>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {state.nextCursor === null ? null : (
          <Button variant="secondary" onClick={() => void loadMore()}>
            Show more
          </Button>
        )}
      </section>

      <Modal
        open={deleting}
        title="Delete this form?"
        onOpenChange={setDeleting}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setDeleting(false);
              }}
            >
              Keep it
            </Button>
            <Button variant="danger" onClick={() => void remove()}>
              Delete form
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg">
          Its submissions stay in Contacts. A form that a page still shows cannot be deleted.
        </p>
      </Modal>
    </div>
  );
}
