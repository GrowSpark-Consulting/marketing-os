'use client';

import { SignInButton, SignOutButton, SignUpButton, useAuth, useUser } from '@clerk/nextjs';
import { INVITATION_TOKEN_PATTERN, type MyBusiness } from '@marketing-os/contracts';
import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorIcon, PeopleIcon, SuccessIcon } from '@/components/ui/icons';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { conflictReason, describeError, forbiddenReason, isNotFound } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';
import { ROLE_LABELS } from '@/lib/format';

/** Holds the token while the user signs in (this tab only; removed once the invitation is used). */
const STORAGE_KEY = 'mos.invitation-token';
const RETURN_URL = '/invitations/accept';

/**
 * Takes the token from `#token=…`, keeps it in sessionStorage and removes it from the address bar,
 * so it is not left in the history or passed on in a sign-in redirect. Browser only.
 */
function takeToken(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (fromHash) {
    sessionStorage.setItem(STORAGE_KEY, fromHash);
    window.history.replaceState(window.history.state, '', window.location.pathname);
    return fromHash;
  }
  return sessionStorage.getItem(STORAGE_KEY);
}

function forgetToken() {
  sessionStorage.removeItem(STORAGE_KEY);
}

function Panel({
  icon,
  title,
  children,
  actions,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-lg">
      <Card className="flex flex-col items-center gap-3 px-6 py-8 text-center">
        <div className="grid size-12 place-items-center rounded-full bg-surface-subtle text-fg-subtle [&_svg]:size-6">
          {icon}
        </div>
        <h1 className="text-title-3 font-semibold text-fg">{title}</h1>
        {children && <div className="text-body text-fg-muted">{children}</div>}
        {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
      </Card>
    </div>
  );
}

type Outcome =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'joined'; business: MyBusiness }
  | { kind: 'failed'; error: unknown };

function primaryLinkClass() {
  return 'inline-flex h-8 items-center rounded-md bg-brand px-4 font-semibold text-white hover:bg-brand-hover';
}

/** Accept invitation (Frontend Plan, day 5): POST the token, then open the business. */
export function AcceptInvitation() {
  const api = useApi();
  const { isLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const [token] = useState(takeToken);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const idempotencyKey = useRef(newIdempotencyKey());
  const email = user?.primaryEmailAddress?.emailAddress;

  async function accept() {
    if (token === null || outcome.kind === 'pending') return;
    setOutcome({ kind: 'pending' });
    try {
      const business = await api.acceptInvitation({ token }, idempotencyKey.current);
      forgetToken();
      setOutcome({ kind: 'joined', business });
    } catch (error) {
      // Final answers: the link can never work again.
      const reason = conflictReason(error);
      if (isNotFound(error) || (reason && reason !== 'concurrent_change')) forgetToken();
      setOutcome({ kind: 'failed', error });
    }
  }

  let content: ReactNode;
  if (token === null || !INVITATION_TOKEN_PATTERN.test(token)) {
    content = (
      <Panel icon={<ErrorIcon />} title="This invitation link is not complete">
        Open the link from the invitation email again. If it still does not work, ask for a new
        invitation.
      </Panel>
    );
  } else if (!isLoaded) {
    content = (
      <SkeletonGroup label="Checking your sign-in">
        <SkeletonText lines={3} />
      </SkeletonGroup>
    );
  } else if (!isSignedIn) {
    content = (
      <Panel
        icon={<PeopleIcon />}
        title="You have been invited to Marketing OS"
        actions={
          <>
            <SignInButton
              mode="redirect"
              forceRedirectUrl={RETURN_URL}
              signUpForceRedirectUrl={RETURN_URL}
            >
              <Button variant="primary">Sign in to accept</Button>
            </SignInButton>
            <SignUpButton
              mode="redirect"
              forceRedirectUrl={RETURN_URL}
              signInForceRedirectUrl={RETURN_URL}
            >
              <Button>Create an account</Button>
            </SignUpButton>
          </>
        }
      >
        Sign in, or create an account, with the email address the invitation was sent to.
      </Panel>
    );
  } else if (outcome.kind === 'joined') {
    content = (
      <Panel
        icon={<SuccessIcon />}
        title={`You joined ${outcome.business.name}`}
        actions={
          <Link href={`/b/${outcome.business.id}`} className={primaryLinkClass()}>
            Open {outcome.business.name}
          </Link>
        }
      >
        Your role is {ROLE_LABELS[outcome.business.role]}.
      </Panel>
    );
  } else if (outcome.kind === 'failed') {
    const error = outcome.error;
    const reason = conflictReason(error);
    if (forbiddenReason(error) === 'email_mismatch') {
      content = (
        <Panel
          icon={<ErrorIcon />}
          title="This invitation is for a different email"
          actions={
            <SignOutButton redirectUrl={RETURN_URL}>
              <Button variant="primary">Sign out and use another account</Button>
            </SignOutButton>
          }
        >
          You are signed in as {email ?? 'another account'}. Sign in with the address the invitation
          was sent to.
        </Panel>
      );
    } else if (reason === 'already_member') {
      content = (
        <Panel
          icon={<SuccessIcon />}
          title="You are already a member"
          actions={
            <Link href="/" className={primaryLinkClass()}>
              Go to Marketing OS
            </Link>
          }
        />
      );
    } else if (isNotFound(error) || (reason && reason !== 'concurrent_change')) {
      content = (
        <Panel icon={<ErrorIcon />} title="This invitation cannot be used">
          {isNotFound(error)
            ? 'The link is not valid. Ask for a new invitation.'
            : describeError(error)}
        </Panel>
      );
    } else {
      content = (
        <Panel
          icon={<ErrorIcon />}
          title="The invitation was not accepted"
          actions={
            <Button variant="primary" onClick={() => void accept()}>
              Try again
            </Button>
          }
        >
          {describeError(error)}
        </Panel>
      );
    }
  } else {
    content = (
      <Panel
        icon={<PeopleIcon />}
        title="Join this business on Marketing OS"
        actions={
          <Button
            variant="primary"
            disabled={outcome.kind === 'pending'}
            onClick={() => void accept()}
          >
            {outcome.kind === 'pending' ? 'Accepting…' : 'Accept invitation'}
          </Button>
        }
      >
        {email ? `You are signed in as ${email}.` : null} Accept to see the business and your role.
      </Panel>
    );
  }

  return <AppShell>{content}</AppShell>;
}
