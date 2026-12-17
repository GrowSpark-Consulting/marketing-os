'use client';

import type { JobState } from '@marketing-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { FoundItemsCard, type FoundItemGroup } from '@/components/brain';
import {
  NewBusinessDashboard,
  OnboardingChat,
  OnboardingConnectStep,
  OnboardingSummaryCard,
  WebsiteScanStatus,
  displaySite,
  type NextStep,
  type OnboardingAnswer,
  type OnboardingAnswerSource,
  type OnboardingAnswerValue,
  type OnboardingQuestion,
  type OnboardingSuggestions,
} from '@/components/onboarding';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { MODULES } from '@/config/modules';

// SAMPLE DATA for design review only. Nothing here calls the API: the onboarding, scan and
// dashboard-summary contracts are pending (apps/web/docs/contract-requests/onboarding-and-dashboard.md).
// The order follows D9 in the Week 2 Backend Plan (business name → website (scan runs while the
// chat continues) → confirm card → industry → description → what you sell → customers and areas
// served → main goal → tone and languages → monthly ad budget → summary card → connect accounts
// (optional) → dashboard). The wording, chips and suggestions below are placeholders, not the
// product's question list, which Raja owns (Frontend Plan: "Onboarding question list and order").

const SAMPLE_INSTAGRAM: OnboardingQuestion = {
  id: 'instagram',
  prompt: 'No problem. Do you have an Instagram page we can link to?',
  label: 'Instagram',
  kind: 'url',
  required: false,
  placeholder: 'instagram.com/yourbusiness',
  skipLabel: 'Skip',
};

const SAMPLE_QUESTIONS: readonly OnboardingQuestion[] = [
  {
    id: 'name',
    prompt: 'Hi! What is your business called?',
    label: 'Business name',
    kind: 'plain',
    required: true,
    maxLength: 120,
  },
  {
    id: 'website',
    prompt: 'Do you have a website? I can read it and fill in a lot of this for you.',
    label: 'Website',
    kind: 'url',
    required: false,
    placeholder: 'example.in',
    skipLabel: 'I do not have a website',
  },
  SAMPLE_INSTAGRAM,
  {
    id: 'industry',
    prompt: 'Which industry are you in?',
    label: 'Industry',
    kind: 'choice',
    required: true,
    options: [
      { value: 'healthcare', label: 'Healthcare' },
      { value: 'education', label: 'Education' },
      { value: 'restaurants', label: 'Restaurants' },
      { value: 'real-estate', label: 'Real estate' },
      { value: 'retail', label: 'Retail' },
      { value: 'services', label: 'Professional services' },
    ],
  },
  {
    id: 'description',
    prompt: 'How would you describe your business to a new customer?',
    label: 'Description',
    kind: 'describing',
    required: true,
    maxLength: 600,
  },
  {
    id: 'offerings',
    prompt: 'What do you sell?',
    label: 'What you sell',
    kind: 'describing',
    required: false,
    maxLength: 600,
  },
  {
    id: 'customers',
    prompt: 'Who are your customers?',
    label: 'Your customers',
    kind: 'describing',
    required: false,
    maxLength: 600,
  },
  {
    id: 'areas',
    prompt: 'Which areas do you serve?',
    label: 'Areas served',
    kind: 'choice',
    required: false,
    multiple: true,
    options: [
      { value: 'neighbourhood', label: 'My neighbourhood' },
      { value: 'city', label: 'My city' },
      { value: 'state', label: 'My state' },
      { value: 'india', label: 'All of India' },
      { value: 'online', label: 'Online only' },
    ],
  },
  {
    id: 'goal',
    prompt: 'What is your main goal right now?',
    label: 'Main goal',
    kind: 'choice',
    required: true,
    options: [
      { value: 'leads', label: 'Get more leads' },
      { value: 'sales', label: 'Sell more online' },
      { value: 'awareness', label: 'Get known locally' },
      { value: 'bookings', label: 'Fill appointments' },
    ],
  },
  {
    id: 'tone',
    prompt: 'How should your marketing sound?',
    label: 'Tone',
    kind: 'choice',
    required: false,
    options: [
      { value: 'friendly', label: 'Friendly' },
      { value: 'professional', label: 'Professional' },
      { value: 'premium', label: 'Premium' },
      { value: 'playful', label: 'Playful' },
    ],
  },
  {
    id: 'languages',
    prompt: 'Which languages do your customers use?',
    label: 'Languages',
    kind: 'choice',
    required: false,
    multiple: true,
    options: [
      { value: 'en', label: 'English' },
      { value: 'hi', label: 'Hindi' },
      { value: 'ta', label: 'Tamil' },
      { value: 'te', label: 'Telugu' },
      { value: 'kn', label: 'Kannada' },
    ],
  },
  {
    id: 'budget',
    prompt: 'Roughly how much would you like to spend on ads each month?',
    label: 'Monthly ad budget',
    kind: 'choice',
    required: false,
    options: [
      { value: 'none', label: 'Nothing yet' },
      { value: 'small', label: 'Under ₹10,000' },
      { value: 'medium', label: '₹10,000 – ₹50,000' },
      { value: 'large', label: 'Over ₹50,000' },
    ],
  },
];

const SAMPLE_SUGGESTIONS: Record<string, readonly string[]> = {
  description: [
    'A friendly family dental clinic in Anna Nagar offering check-ups, cleaning, braces and implants.',
    'Gentle, modern dental care for the whole family, six days a week.',
    'Your neighbourhood dentist for painless treatment and bright smiles.',
  ],
  offerings: [
    'Check-ups, cleaning, fillings, root canals, braces, aligners and implants.',
    'General and cosmetic dentistry, including teeth whitening.',
    'Dental treatment plans for families, with easy monthly payments.',
  ],
  customers: [
    'Families in Anna Nagar and nearby areas.',
    'Working professionals who want evening appointments.',
    'Parents looking for a gentle dentist for their children.',
  ],
};

/** Starter-pack suggestions, used when AI is switched off in this demo (same screen, no error). */
const SAMPLE_STARTER_PACK: Record<string, readonly string[]> = {
  description: ['A trusted local clinic that puts patients first.'],
  offerings: ['Consultations and treatments for every age.'],
  customers: ['People living and working nearby.'],
};

const SAMPLE_FOUND: readonly FoundItemGroup[] = [
  {
    id: 'about',
    title: 'About your business',
    items: [
      { id: 'f1', label: 'Business name', value: 'Smile Dental Clinic', confidence: 'high' },
      {
        id: 'f2',
        label: 'Tagline',
        value: 'Healthy smiles for the whole family',
        confidence: 'high',
      },
      {
        id: 'f3',
        label: 'Description',
        value: 'Complete dental care for families, from first check-ups to implants.',
        confidence: 'high',
        multiline: true,
      },
    ],
  },
  {
    id: 'contact',
    title: 'Contact details',
    items: [
      { id: 'f4', label: 'Phone', value: '+91 98400 00000', confidence: 'high' },
      { id: 'f5', label: 'Opening hours', value: 'Mon–Sat 9 am – 8 pm', confidence: 'low' },
    ],
  },
  {
    id: 'social',
    title: 'Social links',
    items: [
      { id: 'f6', label: 'Instagram', value: 'instagram.com/smiledental', confidence: 'high' },
    ],
  },
];

const FOLLOW_UP = 'Could you tell me a little more? For example, what makes you different?';

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

type Role = 'owner' | 'editor' | 'viewer';
const ROLES: readonly { value: Role; label: string }[] = [
  { value: 'owner', label: 'Owner' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];
type Stage = 'chat' | 'connect' | 'dashboard';
type ScanOutcome = 'found' | 'fails';

export function OnboardingDay10Demo() {
  const [role, setRole] = useState<Role>('owner');
  const [failSaves, setFailSaves] = useState(false);
  const [aiOff, setAiOff] = useState(false);
  const [scanOutcome, setScanOutcome] = useState<ScanOutcome>('found');
  const [run, setRun] = useState(0);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Badge tone="warning" className="self-start">
          Sample data: simulated in this page, no API calls
        </Badge>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <ChipGroup label="View as">
            {ROLES.map(({ value, label }) => (
              <Chip
                key={value}
                label={label}
                selected={role === value}
                onSelectedChange={() => {
                  setRole(value);
                }}
              />
            ))}
          </ChipGroup>
          <ChipGroup label="Website scan outcome">
            <Chip
              label="Scan finds items"
              selected={scanOutcome === 'found'}
              onSelectedChange={() => {
                setScanOutcome('found');
              }}
            />
            <Chip
              label="Scan fails"
              selected={scanOutcome === 'fails'}
              onSelectedChange={() => {
                setScanOutcome('fails');
              }}
            />
          </ChipGroup>
          <ChipGroup label="Simulate">
            <Chip label="Saves fail" selected={failSaves} onSelectedChange={setFailSaves} />
            <Chip label="AI unavailable" selected={aiOff} onSelectedChange={setAiOff} />
          </ChipGroup>
          <Button
            size="sm"
            onClick={() => {
              setRun((current) => current + 1);
            }}
          >
            Start over
          </Button>
        </div>
      </div>

      <OnboardingFlow
        key={run}
        canEdit={role !== 'viewer'}
        canAct={role === 'owner'}
        failSaves={failSaves}
        aiOff={aiOff}
        scanOutcome={scanOutcome}
      />

      <ScanStatesGallery />
    </div>
  );
}

function OnboardingFlow({
  canEdit,
  canAct,
  failSaves,
  aiOff,
  scanOutcome,
}: {
  canEdit: boolean;
  canAct: boolean;
  failSaves: boolean;
  aiOff: boolean;
  scanOutcome: ScanOutcome;
}) {
  const [answers, setAnswers] = useState<Record<string, OnboardingAnswer>>({});
  const [current, setCurrent] = useState<string | null>('name');
  const [followUpFor, setFollowUpFor] = useState<string | null>(null);
  const [followUpsAsked, setFollowUpsAsked] = useState<readonly string[]>([]);
  const [scan, setScan] = useState<{ site: string; state: JobState; attempt: number } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [stage, setStage] = useState<Stage>('chat');
  const cardRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ id: string; items: readonly string[] } | null>(null);

  // Settings that change mid-run are read through refs, so timers see the latest value.
  const settings = useRef({ failSaves, aiOff, scanOutcome });
  useEffect(() => {
    settings.current = { failSaves, aiOff, scanOutcome };
  }, [failSaves, aiOff, scanOutcome]);

  // The Instagram question is asked only when there is no website (D9).
  const questions = SAMPLE_QUESTIONS.filter(
    (question) => question.id !== 'instagram' || answers.website?.status === 'skipped',
  );
  const answered = questions.filter((question) => answers[question.id] !== undefined).length;

  // Simulated scan: queued → running → completed or failed. Real states come from the server.
  const scanAttempt = scan?.attempt;
  useEffect(() => {
    if (scanAttempt === undefined) return;
    let cancelled = false;
    const step = (state: JobState) => {
      if (!cancelled) setScan((value) => (value ? { ...value, state } : value));
    };
    void wait(1200)
      .then(() => {
        step('running');
        return wait(4000);
      })
      .then(() => {
        step(settings.current.scanOutcome === 'fails' ? 'failed' : 'completed');
      });
    return () => {
      cancelled = true;
    };
  }, [scanAttempt]);

  // Simulated suggestions for describing questions.
  const currentQuestion = questions.find((question) => question.id === current);
  const describing = currentQuestion?.kind === 'describing' ? currentQuestion.id : null;
  useEffect(() => {
    if (!describing) return;
    let cancelled = false;
    void wait(900).then(() => {
      if (cancelled) return;
      const source = settings.current.aiOff ? SAMPLE_STARTER_PACK : SAMPLE_SUGGESTIONS;
      setLoaded({ id: describing, items: source[describing] ?? [] });
    });
    return () => {
      cancelled = true;
    };
  }, [describing]);

  const suggestions: OnboardingSuggestions = !describing
    ? { status: 'none' }
    : loaded?.id === describing
      ? { status: 'ready', items: loaded.items }
      : { status: 'loading' };

  function nextAfter(id: string, next: Record<string, OnboardingAnswer>) {
    const list = SAMPLE_QUESTIONS.filter(
      (question) => question.id !== 'instagram' || next.website?.status === 'skipped',
    );
    const index = list.findIndex((question) => question.id === id);
    return list.slice(index + 1).find((question) => next[question.id] === undefined)?.id ?? null;
  }

  async function serverCall() {
    await wait(600);
    if (settings.current.failSaves) throw new Error('Sample failure');
  }

  async function answer(id: string, value: OnboardingAnswerValue, source: OnboardingAnswerSource) {
    await serverCall();
    const next = { ...answers, [id]: { status: 'answered', value, source } as const };
    setAnswers(next);
    if (id === 'website' && typeof value === 'string') {
      setScan({ site: value, state: 'queued', attempt: 1 });
      setConfirmed(false);
    }
    // One follow-up for a vague describing answer (the server decides; simulated here).
    const question = SAMPLE_QUESTIONS.find((item) => item.id === id);
    if (
      question?.kind === 'describing' &&
      typeof value === 'string' &&
      value.length < 25 &&
      !followUpsAsked.includes(id)
    ) {
      setFollowUpsAsked((asked) => [...asked, id]);
      setFollowUpFor(id);
      return;
    }
    setFollowUpFor(null);
    setCurrent(nextAfter(id, next));
  }

  async function skip(id: string) {
    await serverCall();
    const next = { ...answers, [id]: { status: 'skipped' } as const };
    setAnswers(next);
    setFollowUpFor(null);
    setCurrent(nextAfter(id, next));
  }

  async function edit(id: string) {
    await serverCall();
    setFollowUpFor(null);
    setCurrent(id);
  }

  async function confirmFound() {
    await wait(800);
    if (settings.current.failSaves) throw new Error('Sample failure');
    setConfirmed(true);
  }

  const name =
    answers.name?.status === 'answered' && typeof answers.name.value === 'string'
      ? answers.name.value
      : 'your business';

  if (stage === 'dashboard') {
    const skipped = questions.filter((question) => answers[question.id]?.status === 'skipped');
    const steps: NextStep[] = [
      { id: 'onboarding', label: 'Answer the onboarding questions', done: true },
      ...skipped.map((question) => ({
        id: `skipped-${question.id}`,
        label: `Add ${question.label.toLowerCase()}`,
        description: 'You skipped this in onboarding. Add it in your Business Brain.',
        done: false,
        href: '#day10-demo',
        actionLabel: 'Add it',
      })),
      {
        id: 'facebook',
        label: 'Connect Facebook',
        description: 'Needed to run Meta ads and read your Instagram posts.',
        done: false,
      },
      {
        id: 'first-campaign',
        label: 'Create your first lead campaign',
        description: 'Available once Meta Ads is built.',
        done: false,
      },
    ];
    return (
      <div className="rounded-lg bg-canvas p-4 sm:p-6">
        <NewBusinessDashboard
          businessName={name}
          headingLevel="h2"
          canAct={canAct}
          nextSteps={{ status: 'ready', steps }}
          modules={MODULES.map((module) => ({
            id: module.id,
            name: module.name,
            description: `Module ${String(module.priority)}`,
          }))}
        />
      </div>
    );
  }

  if (stage === 'connect') {
    return (
      <OnboardingConnectStep
        onContinue={() => {
          setStage('dashboard');
        }}
      />
    );
  }

  const scanSlot = scan && (
    <>
      <WebsiteScanStatus
        site={scan.site}
        state={scan.state}
        onRetry={
          canEdit
            ? () => {
                setScan((value) =>
                  value ? { ...value, state: 'queued', attempt: value.attempt + 1 } : value,
                );
              }
            : undefined
        }
      />
      {scan.state === 'completed' && (
        <div
          ref={cardRef}
          tabIndex={-1}
          className="scroll-mt-16 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <FoundItemsCard
            key={scan.attempt}
            title={`Found on ${displaySite(scan.site)}`}
            canEdit={canEdit}
            groups={SAMPLE_FOUND.map((group) =>
              group.id === 'about'
                ? {
                    ...group,
                    items: group.items.map((item) =>
                      // The name typed in the chat is already accepted in the Brain.
                      item.id === 'f1' && answers.name?.status === 'answered'
                        ? { ...item, accepted: name }
                        : item,
                    ),
                  }
                : group,
            )}
            onConfirm={confirmFound}
          />
        </div>
      )}
    </>
  );

  // While the user keeps answering, the card appears higher up without moving the question, so a
  // note beside the input says it is there.
  const notice =
    scan && current !== null && scan.state === 'completed' && !confirmed ? (
      <ScanNotice
        text={`We finished reading ${displaySite(scan.site)}.`}
        actionLabel="Review what we found"
        onAction={() => {
          cardRef.current?.scrollIntoView({ block: 'start' });
          cardRef.current?.focus({ preventScroll: true });
        }}
      />
    ) : scan && current !== null && scan.state === 'failed' ? (
      <ScanNotice
        text={`We could not read ${displaySite(scan.site)}. Carry on with the questions.`}
      />
    ) : null;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
      <OnboardingChat
        questions={questions}
        answers={answers}
        currentQuestionId={current}
        progress={{ done: answered, total: questions.length }}
        suggestions={suggestions}
        followUp={followUpFor === current ? FOLLOW_UP : null}
        after={scanSlot ? { website: scanSlot } : undefined}
        notice={notice}
        canEdit={canEdit}
        onAnswer={answer}
        onSkip={skip}
        onEdit={edit}
        summary={
          <OnboardingSummaryCard
            questions={questions}
            answers={answers}
            canEdit={canEdit}
            onEdit={edit}
            onFinish={async () => {
              await serverCall();
              await wait(700);
              setStage('connect');
            }}
          />
        }
      />
      {scan?.state === 'completed' && !confirmed && current === null && (
        <p className="text-caption text-fg-muted">
          The confirm card above is still waiting. Finishing does not save its items.
        </p>
      )}
    </div>
  );
}

function ScanNotice({
  text,
  actionLabel,
  onAction,
}: {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-surface-subtle px-3 py-2 text-caption text-fg-muted">
      {text}
      {actionLabel && onAction && (
        <Button size="sm" variant="subtle" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </p>
  );
}

/** Every scan state side by side, for review. */
function ScanStatesGallery() {
  const states: readonly JobState[] = ['queued', 'running', 'retrying', 'completed', 'failed'];
  return (
    <section aria-labelledby="day10-scan-states" className="flex flex-col gap-3">
      <h3 id="day10-scan-states" className="text-body font-semibold text-fg">
        Website scan states (server job states)
      </h3>
      <div className="grid gap-3 md:grid-cols-2">
        {states.map((state) => (
          <div key={state} className="flex flex-col gap-1">
            <span className="text-caption text-fg-muted">{state}</span>
            <WebsiteScanStatus
              site="https://www.smiledental.example/"
              state={state}
              onRetry={state === 'failed' ? () => undefined : undefined}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
