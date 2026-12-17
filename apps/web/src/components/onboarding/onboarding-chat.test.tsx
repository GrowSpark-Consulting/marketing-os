import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { OnboardingChat, type OnboardingChatProps } from './onboarding-chat';
import type { OnboardingAnswer, OnboardingQuestion } from './onboarding-model';

// Test fixtures only (UI types); the real questions come from Dev A's contract.
const QUESTIONS: OnboardingQuestion[] = [
  {
    id: 'name',
    prompt: 'What is your business called?',
    label: 'Business name',
    kind: 'plain',
    required: true,
  },
  {
    id: 'website',
    prompt: 'Do you have a website?',
    label: 'Website',
    kind: 'url',
    required: false,
    skipLabel: 'I do not have a website',
  },
  {
    id: 'industry',
    prompt: 'Which industry are you in?',
    label: 'Industry',
    kind: 'choice',
    required: true,
    options: [
      { value: 'health', label: 'Healthcare' },
      { value: 'food', label: 'Restaurants' },
    ],
  },
  {
    id: 'languages',
    prompt: 'Which languages do you use?',
    label: 'Languages',
    kind: 'choice',
    required: false,
    multiple: true,
    options: [
      { value: 'en', label: 'English' },
      { value: 'ta', label: 'Tamil' },
    ],
  },
  {
    id: 'description',
    prompt: 'How would you describe your business?',
    label: 'Description',
    kind: 'describing',
    required: true,
  },
];

function serverError() {
  return new ApiRequestError({
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
    message: 'down',
    requestId: 'req_1',
  });
}

function renderChat(props: Partial<OnboardingChatProps> = {}) {
  const callbacks = {
    onAnswer: vi.fn(() => Promise.resolve()),
    onSkip: vi.fn(() => Promise.resolve()),
    onEdit: vi.fn(() => Promise.resolve()),
  };
  render(
    <OnboardingChat
      questions={QUESTIONS}
      answers={{}}
      currentQuestionId="name"
      progress={{ done: 0, total: 5 }}
      canEdit
      {...callbacks}
      {...props}
    />,
  );
  return callbacks;
}

/** A small server stand-in: answering moves to the next unanswered question, like GET …/onboarding. */
function Harness({ onAnswer }: { onAnswer: OnboardingChatProps['onAnswer'] }) {
  const [answers, setAnswers] = useState<Record<string, OnboardingAnswer>>({});
  const next = QUESTIONS.find((question) => answers[question.id] === undefined)?.id ?? null;
  return (
    <OnboardingChat
      questions={QUESTIONS}
      answers={answers}
      currentQuestionId={next}
      progress={{ done: Object.keys(answers).length, total: QUESTIONS.length }}
      canEdit
      summary={<p>Summary card</p>}
      onAnswer={async (id, value, source) => {
        await onAnswer(id, value, source);
        setAnswers((current) => ({ ...current, [id]: { status: 'answered', value, source } }));
      }}
      onSkip={(id) => {
        setAnswers((current) => ({ ...current, [id]: { status: 'skipped' } }));
        return Promise.resolve();
      }}
      onEdit={() => Promise.resolve()}
    />
  );
}

describe('OnboardingChat', () => {
  it('asks one question at a time and keeps earlier answers visible', async () => {
    const user = userEvent.setup();
    const onAnswer = vi.fn(() => Promise.resolve());
    render(<Harness onAnswer={onAnswer} />);

    const log = screen.getByRole('log', { name: 'Onboarding chat' });
    expect(within(log).getByText('What is your business called?')).toBeTruthy();
    expect(within(log).queryByText('Do you have a website?')).toBeNull();

    await user.type(screen.getByLabelText('Business name'), 'Smile Dental{Enter}');
    expect(onAnswer).toHaveBeenCalledWith('name', 'Smile Dental', 'typed');
    expect(within(log).getByText('Smile Dental')).toBeTruthy();
    expect(within(log).getByText('Do you have a website?')).toBeTruthy();
    // Focus moves to the new question's input.
    expect(document.activeElement).toBe(screen.getByLabelText('Website'));

    await user.click(screen.getByRole('button', { name: 'I do not have a website' }));
    expect(within(log).getByText('Skipped')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Healthcare' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenLastCalledWith('industry', 'health', 'chip');
    expect(within(log).getByText('Healthcare')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'English' }));
    await user.click(screen.getByRole('button', { name: 'Tamil' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenLastCalledWith('languages', ['en', 'ta'], 'chip');
    expect(within(log).getByText('English, Tamil')).toBeTruthy();

    await user.type(screen.getByLabelText('Description'), 'Family dentistry');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Summary card')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('5');
  });

  it('shows the server progress', () => {
    renderChat({ progress: { done: 3, total: 12 } });
    expect(screen.getByText('3 of 12 questions done')).toBeTruthy();
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('3');
    expect(bar.getAttribute('aria-valuemax')).toBe('12');
  });

  it('does not send an empty or invalid answer', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderChat();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Type an answer.')).toBeTruthy();
    expect(screen.getByLabelText('Business name').getAttribute('aria-invalid')).toBe('true');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('checks and normalises a website address', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderChat({ currentQuestionId: 'website' });
    await user.type(screen.getByLabelText('Website'), 'my site{Enter}');
    expect(screen.getByText(/Enter a web address/)).toBeTruthy();
    expect(onAnswer).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Website'));
    await user.type(screen.getByLabelText('Website'), 'smiledental.in{Enter}');
    expect(onAnswer).toHaveBeenCalledWith('website', 'https://smiledental.in/', 'typed');
  });

  it('needs a chip for a choice question', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderChat({ currentQuestionId: 'industry' });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('alert').textContent).toContain('Pick an option.');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('keeps only one chip on a single-choice question', async () => {
    const user = userEvent.setup();
    renderChat({ currentQuestionId: 'industry' });
    await user.click(screen.getByRole('button', { name: 'Healthcare' }));
    await user.click(screen.getByRole('button', { name: 'Restaurants' }));
    expect(screen.getByRole('button', { name: 'Healthcare' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.getByRole('button', { name: 'Restaurants' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('has no Skip on a required question', () => {
    renderChat();
    expect(screen.queryByRole('button', { name: /skip/i })).toBeNull();
    expect(screen.getByText('Required')).toBeTruthy();
  });

  it('shows saving, blocks a second send, and keeps the answer after a failure', async () => {
    const user = userEvent.setup();
    let reject: (error: Error) => void = () => undefined;
    const onAnswer = vi.fn(
      () =>
        new Promise<void>((_, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    renderChat({ onAnswer });
    await user.type(screen.getByLabelText('Business name'), 'Smile Dental');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    const saving = screen.getByRole<HTMLButtonElement>('button', { name: 'Saving…' });
    expect(saving.disabled).toBe(true);
    expect(saving.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByLabelText<HTMLButtonElement>('Business name').disabled).toBe(true);
    await user.click(saving);
    expect(onAnswer).toHaveBeenCalledTimes(1);

    await act(async () => {
      reject(serverError());
      await Promise.resolve();
    });
    expect(screen.getByRole('alert').textContent).toContain('Your answer is still here.');
    expect(screen.getByLabelText<HTMLInputElement>('Business name').value).toBe('Smile Dental');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(false);
  });

  it('uses a suggestion as is, or records that it was edited', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderChat({
      currentQuestionId: 'description',
      suggestions: { status: 'ready', items: ['A family dental clinic.', 'Painless dentistry.'] },
    });
    await user.click(screen.getByRole('button', { name: /A family dental clinic/ }));
    expect(screen.getByLabelText<HTMLInputElement>('Description').value).toBe(
      'A family dental clinic.',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenCalledWith('description', 'A family dental clinic.', 'suggestion');
  });

  it('marks an edited suggestion', async () => {
    const user = userEvent.setup();
    const { onAnswer } = renderChat({
      currentQuestionId: 'description',
      suggestions: { status: 'ready', items: ['A family dental clinic.'] },
    });
    await user.click(screen.getByRole('button', { name: /A family dental clinic/ }));
    await user.type(screen.getByLabelText('Description'), ' Open Sundays.');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAnswer).toHaveBeenCalledWith(
      'description',
      'A family dental clinic. Open Sundays.',
      'suggestionEdited',
    );
  });

  it('shows a loading state while suggestions are written', () => {
    renderChat({ currentQuestionId: 'description', suggestions: { status: 'loading' } });
    expect(screen.getByRole('status').textContent).toContain('Writing suggestions…');
    expect(screen.getByLabelText<HTMLButtonElement>('Description').disabled).toBe(false);
  });

  it('shows the AI follow-up after the question it is about', () => {
    renderChat({ currentQuestionId: 'description', followUp: 'Who do you mostly treat?' });
    const text = screen.getByRole('log').textContent;
    expect(text.indexOf('Who do you mostly treat?')).toBeGreaterThan(
      text.indexOf('How would you describe your business?'),
    );
  });

  it('offers Edit on earlier answers and prefills the question being edited', async () => {
    const user = userEvent.setup();
    const answers: Record<string, OnboardingAnswer> = {
      name: { status: 'answered', value: 'Smile Dental', source: 'typed' },
      website: { status: 'skipped' },
    };
    const { onEdit } = renderChat({ answers, currentQuestionId: 'industry' });
    await user.click(screen.getByRole('button', { name: 'Edit Business name' }));
    expect(onEdit).toHaveBeenCalledWith('name');
  });

  it('prefills an earlier answer when the server asks it again', () => {
    renderChat({
      answers: { name: { status: 'answered', value: 'Smile Dental', source: 'typed' } },
      currentQuestionId: 'name',
    });
    expect(screen.getByLabelText<HTMLInputElement>('Business name').value).toBe('Smile Dental');
  });

  it('shows content after an answer, like the website scan', () => {
    renderChat({
      answers: { website: { status: 'answered', value: 'https://a.in/', source: 'typed' } },
      currentQuestionId: 'industry',
      after: { website: <p>Reading your website…</p> },
    });
    expect(screen.getByText('Reading your website…')).toBeTruthy();
  });

  it('shows a notice in the chat, right above the input', () => {
    renderChat({
      answers: { website: { status: 'answered', value: 'https://a.in/', source: 'typed' } },
      currentQuestionId: 'industry',
      notice: <p>We finished reading a.in.</p>,
    });
    const log = screen.getByRole('log');
    const items = log.querySelectorAll(':scope > li');
    expect(items[items.length - 1]?.textContent).toBe('We finished reading a.in.');
  });

  it('is read-only for a Viewer', () => {
    renderChat({
      canEdit: false,
      answers: { name: { status: 'answered', value: 'Smile Dental', source: 'typed' } },
      currentQuestionId: 'website',
    });
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(screen.getByText(/Ask an Owner, Admin or Editor/)).toBeTruthy();
    expect(screen.getByText('Smile Dental')).toBeTruthy();
  });
});
