import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';

export type OnboardingConnectStepProps = {
  /** Go on to the dashboard. */
  onContinue: () => void;
  /**
   * Starts Connect with Facebook (Owner with a recent sign-in, rule 12). Omitted until the
   * connected-account screens exist (Week 2, day 13): the button shows "Coming soon".
   */
  onConnectFacebook?: (() => void) | undefined;
};

/** "Connect accounts (optional)" between the summary card and the dashboard (D9 order). */
export function OnboardingConnectStep({
  onContinue,
  onConnectFacebook,
}: OnboardingConnectStepProps) {
  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Connect your accounts (optional)"
        description="Connect Facebook to run ads and read your Instagram posts. You can do this later in Connected accounts."
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button disabled={!onConnectFacebook} onClick={onConnectFacebook} className="me-auto">
          Connect Facebook
          {!onConnectFacebook && <Badge>Coming soon</Badge>}
        </Button>
        <Button variant="primary" onClick={onContinue}>
          Go to dashboard
        </Button>
      </div>
    </Card>
  );
}
