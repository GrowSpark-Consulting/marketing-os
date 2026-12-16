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
