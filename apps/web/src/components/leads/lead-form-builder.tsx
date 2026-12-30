'use client';

import {
  LEAD_FORM_BUTTONS,
  LEAD_FORM_DEFAULT_CONSENT_INTRO,
  LEAD_FORM_LIMITS,
  LEAD_FORM_LOCALES,
  LEAD_FORM_STANDARD_QUESTIONS,
} from '@marketing-os/contracts';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox, RadioGroup } from '@/components/ui/choice';
import { DismissIcon } from '@/components/ui/icons';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import type { CreateLeadFormBody } from '@/lib/api/endpoints-lead-forms';
import { describeError, describeIssueCode, validationIssues } from '@/lib/api/errors';
import {
  STANDARD_QUESTION_LABELS,
  THANK_YOU_BUTTON_LABELS,
  emptyLeadForm,
  leadFormErrors,
  localeLabel,
  move,
  toCreateLeadFormBody,
  type CustomQuestionDraft,
  type LeadFormDraft,
  type LeadFormErrors,
  type QuestionDraft,
} from './lead-form-model';

export type LeadFormBuilderProps = {
  /** The Facebook Pages Marketing OS uses and may use now. */
  pages: readonly { id: string; name: string }[];
  defaultPageId: string | null;
  /** Active text fields of the business's contacts. */
  textFields: readonly { id: string; label: string }[];
  /** The Business Brain's accepted privacy policy page, to start from. */
  privacyUrl: string;
  /** Creates the form on Facebook. Throw to show the failure; the draft stays. */
  onCreate: (body: CreateLeadFormBody) => Promise<void>;
  onCancel: () => void;
};

/** The API's issues by path, in our sentences. */
function serverErrors(error: unknown): LeadFormErrors {
  return Object.fromEntries(
    validationIssues(error).map((issue) => [issue.path, describeIssueCode(issue)]),
  );
}

/**
 * Builds a Meta instant form: questions, optional consent boxes, privacy link and thank-you screen.
 * A form cannot be changed on Facebook once it is made, so problems show before it is sent and a
 * refused form keeps everything typed.
 */
export function LeadFormBuilder({
  pages,
  defaultPageId,
  textFields,
  privacyUrl,
  onCreate,
  onCancel,
}: LeadFormBuilderProps) {
  const { business } = useBusiness();
  const [draft, setDraft] = useState<LeadFormDraft>(() =>
    emptyLeadForm({
      pageId: pages.find((page) => page.id === defaultPageId)?.id ?? pages[0]?.id ?? '',
      privacyUrl,
      businessName: business.name,
    }),
  );
  /** Problems show after the first try to create, then follow every change. */
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  const change = (part: Partial<LeadFormDraft>) => {
    setFailure(null);
    setDraft((current) => ({ ...current, ...part }));
  };
  const setQuestions = (questions: QuestionDraft[]) => {
    change({ questions });
  };

  const fromServer = serverErrors(failure);
  const errors: LeadFormErrors = { ...fromServer, ...(tried ? leadFormErrors(draft) : {}) };
  const errorCount = Object.keys(errors).length;

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    setTried(true);
    setFailure(null);
    if (Object.keys(leadFormErrors(draft)).length > 0) {
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    inFlight.current = true;
    setCreating(true);
    try {
      await onCreate(toCreateLeadFormBody(draft));
    } catch (error) {
      setFailure(error);
    } finally {
      inFlight.current = false;
      setCreating(false);
    }
  };

  return (
    <form
      ref={formRef}
      noValidate
      aria-label="New lead form"
      onSubmit={(event) => {
        void submit(event);
      }}
      className="flex min-w-0 flex-col gap-4"
    >
      <Card className="flex flex-col gap-4">
        <CardHeader
          className="mb-0"
          title="Form"
          description="Facebook does not let a form be changed later. To change one, make a new form."
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Form name"
            required
            value={draft.name}
            maxLength={LEAD_FORM_LIMITS.nameMax}
            hint="Only your team sees this."
            error={errors.name}
            onChange={(event) => {
              change({ name: event.target.value });
            }}
          />
          <Select
            label="Facebook Page"
            required
            placeholder="Choose a Page"
            value={draft.pageId}
            error={errors.pageId}
            onChange={(event) => {
              change({ pageId: event.target.value });
            }}
          >
            {pages.map((page) => (
              <option key={page.id} value={page.id}>
                {page.name}
              </option>
            ))}
          </Select>
          <Select
            label="Language"
            value={draft.locale}
            hint="Facebook shows its own questions in this language."
            onChange={(event) => {
              const locale = LEAD_FORM_LOCALES.find((value) => value === event.target.value);
              if (locale) change({ locale });
            }}
          >
            {LEAD_FORM_LOCALES.map((locale) => (
              <option key={locale} value={locale}>
                {localeLabel(locale)}
              </option>
            ))}
          </Select>
        </div>
      </Card>

      <QuestionsCard
        questions={draft.questions}
        textFields={textFields}
        errors={errors}
        onChange={setQuestions}
      />

      <Card className="flex flex-col gap-3">
        <CardHeader
          className="mb-0"
          title="Consent (optional)"
          description="A phone number or an email alone is not permission to send messages. Add a box for each channel you want to use."
        />
        <ConsentChannel
          label="Ask to send WhatsApp messages"
          value={draft.whatsapp}
          error={errors['consent.whatsapp.text']}
          onChange={(whatsapp) => {
            change({ whatsapp });
          }}
        />
        <ConsentChannel
          label="Ask to send emails"
          value={draft.email}
          error={errors['consent.email.text']}
          onChange={(email) => {
            change({ email });
          }}
        />
        {(draft.whatsapp.on || draft.email.on) && (
          <TextAreaField
            label="Text above the boxes"
            rows={2}
            value={draft.consentIntro}
            hint={`Left empty: “${LEAD_FORM_DEFAULT_CONSENT_INTRO}”`}
            error={errors['consent.intro']}
            onChange={(event) => {
              change({ consentIntro: event.target.value });
            }}
          />
        )}
      </Card>

      <Card className="flex flex-col gap-4">
        <CardHeader
          className="mb-0"
          title="Privacy policy"
          description="Facebook asks for this link on every form."
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Link to your privacy policy"
            type="url"
            inputMode="url"
            placeholder="https://"
            value={draft.privacyUrl}
            hint={
              privacyUrl === ''
                ? 'Left empty, the link saved in your Business Brain is used.'
                : 'From your Business Brain. You can change it for this form.'
            }
            error={errors['privacyPolicy.url'] ?? errors.privacyPolicy}
            onChange={(event) => {
              change({ privacyUrl: event.target.value });
            }}
          />
          <TextField
            label="Link text"
            placeholder="Privacy policy"
            value={draft.privacyLinkText}
            maxLength={LEAD_FORM_LIMITS.privacyLinkTextMax}
            error={errors['privacyPolicy.linkText']}
            onChange={(event) => {
              change({ privacyLinkText: event.target.value });
            }}
          />
        </div>
      </Card>

      <ThankYouCard draft={draft} errors={errors} onChange={change} />

      <div className="flex flex-col gap-3">
        {errorCount > 0 && (
          <p role="alert" className="text-body text-danger-fg">
            {errorCount === 1
              ? 'One field needs your attention.'
              : `${String(errorCount)} fields need your attention.`}
          </p>
        )}
        {failure !== null && Object.keys(fromServer).length === 0 && (
          <p role="alert" className="text-body text-danger-fg">
            The form was not created. {describeError(failure)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onCancel} disabled={creating}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={creating}>
            {creating ? 'Creating on Facebook…' : 'Create form on Facebook'}
          </Button>
        </div>
      </div>
    </form>
  );
}

function QuestionsCard({
  questions,
  textFields,
  errors,
  onChange,
}: {
  questions: QuestionDraft[];
  textFields: LeadFormBuilderProps['textFields'];
  errors: LeadFormErrors;
  onChange: (questions: QuestionDraft[]) => void;
}) {
  const nextId = useRef(0);
  const full = questions.length >= LEAD_FORM_LIMITS.questionsMax;
  const unused = LEAD_FORM_STANDARD_QUESTIONS.filter(
    (type) => !questions.some((question) => question.type === type),
  );
  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Questions"
        description="Ask for a phone number or an email, so you can reach the person. Fewer questions bring more leads."
      />
      {errors.questions !== undefined && (
        <p role="alert" className="text-body text-danger-fg">
          {errors.questions}
        </p>
      )}
      <ol aria-label="Questions" className="flex flex-col divide-y divide-stroke">
        {questions.map((question, index) => {
          const name =
            question.type === 'custom'
              ? question.label.trim() || 'Your question'
              : STANDARD_QUESTION_LABELS[question.type];
          return (
            <li key={question.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 truncate text-body font-semibold text-fg">
                  {index + 1}. {name}
                </p>
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={`Move “${name}” up`}
                  disabled={index === 0}
                  onClick={() => {
                    onChange(move(questions, index, -1));
                  }}
                >
                  Up
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={`Move “${name}” down`}
                  disabled={index === questions.length - 1}
                  onClick={() => {
                    onChange(move(questions, index, 1));
                  }}
                >
                  Down
                </Button>
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={`Remove “${name}”`}
                  onClick={() => {
                    onChange(questions.filter((other) => other.id !== question.id));
                  }}
                >
                  <DismissIcon />
                </Button>
              </div>
              {question.type === 'custom' && (
                <CustomQuestionFields
                  question={question}
                  textFields={textFields}
                  error={(field) => errors[`questions.${String(index)}.${field}`]}
                  onChange={(next) => {
                    onChange(questions.map((other) => (other.id === question.id ? next : other)));
                  }}
                />
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap gap-2">
        {unused.map((type) => (
          <Button
            key={type}
            size="sm"
            disabled={full}
            onClick={() => {
              onChange([...questions, { id: type, type }]);
            }}
          >
            Add {STANDARD_QUESTION_LABELS[type].toLowerCase()}
          </Button>
        ))}
        <Button
          size="sm"
          disabled={full}
          onClick={() => {
            nextId.current += 1;
            onChange([
              ...questions,
              {
                id: `custom-${String(nextId.current)}`,
                type: 'custom',
                label: '',
                answer: 'text',
                options: '',
                customFieldId: '',
              },
            ]);
          }}
        >
          Add your own question
        </Button>
      </div>
      {full && (
        <p className="text-caption text-fg-subtle">
          A form can have at most {LEAD_FORM_LIMITS.questionsMax} questions.
        </p>
      )}
    </Card>
  );
}

function CustomQuestionFields({
  question,
  textFields,
  error,
  onChange,
}: {
  question: CustomQuestionDraft;
  textFields: LeadFormBuilderProps['textFields'];
  error: (field: 'label' | 'options' | 'customFieldId') => string | undefined;
  onChange: (question: CustomQuestionDraft) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <TextField
        label="Question"
        required
        value={question.label}
        maxLength={LEAD_FORM_LIMITS.labelMax}
        error={error('label')}
        onChange={(event) => {
          onChange({ ...question, label: event.target.value });
        }}
      />
      <Select
        label="Save the answer in"
        value={question.customFieldId}
        error={error('customFieldId')}
        onChange={(event) => {
          onChange({ ...question, customFieldId: event.target.value });
        }}
      >
        <option value="">The contact’s timeline</option>
        {textFields.map((field) => (
          <option key={field.id} value={field.id}>
            {field.label}
          </option>
        ))}
      </Select>
      <RadioGroup
        legend="Answer"
        inline
        value={question.answer}
        options={[
          { value: 'text', label: 'Free text' },
          { value: 'choice', label: 'Choose from a list' },
        ]}
        onChange={(answer) => {
          onChange({ ...question, answer });
        }}
      />
      {question.answer === 'choice' && (
        <TextAreaField
          label="Answers to choose from"
          required
          hint="One per line, 2 to 10."
          value={question.options}
          error={error('options')}
          onChange={(event) => {
            onChange({ ...question, options: event.target.value });
          }}
        />
      )}
    </div>
  );
}

function ConsentChannel({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: { on: boolean; text: string };
  error: string | undefined;
  onChange: (value: { on: boolean; text: string }) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Checkbox
        label={label}
        description="People may leave this box empty, and it is never ticked for them."
        checked={value.on}
        onChange={(on) => {
          onChange({ ...value, on });
        }}
      />
      {value.on && (
        <TextAreaField
          label={`${label}: the exact words people see`}
          required
          rows={2}
          value={value.text}
          maxLength={LEAD_FORM_LIMITS.consentTextMax}
          hint="These words are kept as proof of consent."
          error={error}
          onChange={(event) => {
            onChange({ ...value, text: event.target.value });
          }}
        />
      )}
    </div>
  );
}

function ThankYouCard({
  draft,
  errors,
  onChange,
}: {
  draft: LeadFormDraft;
  errors: LeadFormErrors;
  onChange: (part: Partial<LeadFormDraft>) => void;
}) {
  const id = useId();
  return (
    <Card className="flex flex-col gap-4" aria-labelledby={id}>
      <CardHeader
        className="mb-0"
        title={<span id={id}>Thank-you screen</span>}
        description="Shown after the person sends the form."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Title"
          required
          value={draft.thankYouTitle}
          maxLength={LEAD_FORM_LIMITS.thankYouTitleMax}
          error={errors['thankYou.title']}
          onChange={(event) => {
            onChange({ thankYouTitle: event.target.value });
          }}
        />
        <Select
          label="Button"
          value={draft.button}
          onChange={(event) => {
            const button = LEAD_FORM_BUTTONS.find((value) => value === event.target.value);
            if (button) onChange({ button });
          }}
        >
          {(['none', 'view_website', 'call_business'] as const).map((button) => (
            <option key={button} value={button}>
              {THANK_YOU_BUTTON_LABELS[button]}
            </option>
          ))}
        </Select>
        {draft.button === 'view_website' && (
          <TextField
            label="Website address"
            required
            type="url"
            inputMode="url"
            placeholder="https://"
            value={draft.websiteUrl}
            error={errors['thankYou.websiteUrl']}
            onChange={(event) => {
              onChange({ websiteUrl: event.target.value });
            }}
          />
        )}
        {draft.button === 'call_business' && (
          <TextField
            label="Phone number"
            required
            type="tel"
            placeholder="+91"
            value={draft.phone}
            error={errors['thankYou.phone']}
            onChange={(event) => {
              onChange({ phone: event.target.value });
            }}
          />
        )}
        {draft.button !== 'none' && (
          <TextField
            label="Button text"
            value={draft.buttonText}
            maxLength={LEAD_FORM_LIMITS.buttonTextMax}
            hint="Left empty, Facebook’s own words are used."
            error={errors['thankYou.buttonText']}
            onChange={(event) => {
              onChange({ buttonText: event.target.value });
            }}
          />
        )}
      </div>
      <TextAreaField
        label="Message"
        rows={2}
        value={draft.thankYouBody}
        maxLength={LEAD_FORM_LIMITS.thankYouBodyMax}
        error={errors['thankYou.body']}
        onChange={(event) => {
          onChange({ thankYouBody: event.target.value });
        }}
      />
    </Card>
  );
}
