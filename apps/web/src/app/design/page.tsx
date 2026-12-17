import type { Metadata } from 'next';
import { AppShell } from '@/components/shell/app-shell';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  InboxIcon,
  PageHeader,
  Skeleton,
  SkeletonGroup,
  SkeletonText,
  TextField,
} from '@/components/ui';
import { AiDay5Demo } from './ai-day5-demo';
import { AiUsageDemo } from './ai-usage-demo';
import { BrainDay8Demo } from './brain-day8-demo';
import { BrainDay9Demo } from './brain-day9-demo';
import { ContactsDay11Demo } from './contacts-day11-demo';
import { AllowanceBannerDemo } from './allowance-banner-demo';
import { HeavyTaskDemo } from './heavy-task-demo';
import { ImportMediaDay12Demo } from './import-media-day12-demo';
import { MetaConnectDay13Demo } from './meta-connect-day13-demo';
import { OnboardingDay10Demo } from './onboarding-day10-demo';
import { Week1Day6Demo } from './week1-day6-demo';
import { ChipsDemo, ModalDemo, SelectDemo, TableDemo, ToastDemo } from './demos';
import { ColourTokens, Elevation, TypeRamp } from './tokens';

export const metadata: Metadata = {
  title: 'Design foundation',
};

/**
 * Component review surface for the Day 1 design foundation. Not linked from the app and not
 * a product screen: it shows each base component and its states. Sample data only.
 */
export default function DesignFoundationPage() {
  return (
    <AppShell>
      <PageHeader
        title="Design foundation"
        description="Tokens and base components from the Marketing OS Figma design system, with their states, for design review. Values without a Figma source are listed in apps/web/docs/design-system.md."
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ColourTokens />
        <TypeRamp />
        <Elevation />

        <Card>
          <CardHeader title="Buttons" description="Primary, secondary, subtle and danger." />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button variant="subtle">Subtle</Button>
            <Button variant="danger">Delete</Button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large</Button>
            <Button variant="primary" disabled>
              Disabled
            </Button>
            <Button disabled>Disabled</Button>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Badges and cards"
            description="Badge tones success, warning, error, info, neutral. Cards: white, 1px border, radius 6."
            actions={<Badge tone="brand">Card action slot</Badge>}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Badge>Draft</Badge>
            <Badge tone="brand">AI draft</Badge>
            <Badge tone="success">Published</Badge>
            <Badge tone="warning">Waiting for approval</Badge>
            <Badge tone="danger">Failed</Badge>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Text fields"
            description="Label, hint, required, error and disabled states."
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Business name" placeholder="GrowSpark" hint="Shown to your team." />
            <TextField
              label="Email"
              type="email"
              required
              defaultValue="not-an-email"
              error="Enter a valid email address."
            />
            <TextField label="Website" type="url" placeholder="https://example.com" />
            <TextField label="Business ID" defaultValue="Read only" disabled />
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Selects"
            description="Native select: controlled, uncontrolled, error and disabled."
          />
          <SelectDemo />
        </Card>

        <Card>
          <CardHeader
            title="Chips"
            description="Toggle with Space or Enter; remove with the × button."
          />
          <ChipsDemo />
        </Card>

        <Card>
          <CardHeader
            title="Modal and toasts"
            description="Dialog with focus management; toasts in four variants."
          />
          <div className="flex flex-col items-start gap-4">
            <ModalDemo />
            <ToastDemo />
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Table"
            description="Headers, rows, cells, loading and empty states. Scrolls sideways on narrow screens."
          />
          <TableDemo />
        </Card>

        <section className="flex flex-col gap-3 lg:col-span-2" aria-labelledby="ai-usage-demo">
          <div>
            <h2 id="ai-usage-demo" className="text-subtitle font-semibold text-fg">
              AI usage card
            </h2>
            <p className="text-body text-fg-subtle">
              Display-only, with sample data (not real usage). Pick a state; the card adapts to its
              own width.
            </p>
          </div>
          <AiUsageDemo />
        </section>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Heavy-task notice"
            description="Shown before a heavy AI task, with sample estimates. Continue and Cancel only report the choice: nothing runs, nothing is charged, nothing is saved."
          />
          <HeavyTaskDemo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Allowance banners"
            description="Driven by the server's allowance level, with sample data. The warning can be dismissed per business and billing period; the reached banner cannot."
          />
          <AllowanceBannerDemo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="AI working, paused, Write with AI & draft badge (Day 5)"
            description="Display-only components with sample callbacks. No API calls or polling are wired yet."
          />
          <AiDay5Demo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Approvals inbox, notifications & activity log (Day 6)"
            description="Display-only components with sample data and callbacks. No API calls are wired yet."
          />
          <Week1Day6Demo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Business Brain editor (Week 2, Day 8)"
            description="Display-only editor with sample data; changes stay in this page. Brain contract pending, no API calls."
          />
          <BrainDay8Demo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Write with AI, brochure upload & confirm card (Week 2, Day 9)"
            description="Sample data, simulated in this page. Contracts pending: no API, AI or R2 calls."
          />
          <BrainDay9Demo />
        </Card>

        <Card id="day10-demo" className="lg:col-span-2">
          <CardHeader
            title="Chat onboarding, website scan, confirm card & empty dashboard (Week 2, Day 10)"
            description="Sample questions in the D9 order, simulated in this page. Onboarding, scan and dashboard contracts pending: no API or AI calls."
          />
          <OnboardingDay10Demo />
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title="Contacts, lead status, consent & duplicates (Week 2, Day 11)"
            description="Sample data, simulated in this page. Contacts contract pending: no API calls."
          />
          <ContactsDay11Demo />
        </Card>

        <Card id="day12-demo" className="lg:col-span-2">
          <CardHeader
            title="Contact import & export, media library (Week 2, Day 12)"
            description="Sample data, simulated in this page. Import/export contract (Developer A) and R2 conventions pending; media contract proposed. No API or R2 calls."
          />
          <ImportMediaDay12Demo />
        </Card>

        <Card id="day13-demo" className="lg:col-span-2">
          <CardHeader
            title="Connect with Facebook, callback & account picker (Week 2, Day 13)"
            description="Sample data, simulated in this page. Meta contract pending (Developer A): no Facebook, API or token is used, and nothing is really connected."
          />
          <MetaConnectDay13Demo />
        </Card>

        <Card>
          <CardHeader title="Empty state" description="Icon, message and an optional action." />
          <EmptyState
            icon={<InboxIcon />}
            title="No approvals waiting"
            description="When AI or a teammate asks for approval, it appears here."
          />
        </Card>

        <Card>
          <CardHeader
            title="Skeleton"
            description="Placeholder while content loads; announced once as “Loading”."
          />
          <SkeletonGroup label="Loading example card…" className="flex items-start gap-3">
            <Skeleton className="size-10 shrink-0 rounded-full" />
            <div className="flex-1">
              <Skeleton className="mb-3 h-4 w-2/5" />
              <SkeletonText lines={3} />
            </div>
          </SkeletonGroup>
        </Card>
      </div>
    </AppShell>
  );
}
