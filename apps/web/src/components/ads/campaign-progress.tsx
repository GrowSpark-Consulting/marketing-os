import type { Campaign } from '@marketing-os/contracts';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { cx } from '@/lib/cx';
import { PUBLISH_STEP_LABELS } from './campaign-status-model';

type StepStatus = Campaign['progress'][number]['status'];
const STEP_BADGES: Readonly<Record<StepStatus, { label: string; tone: BadgeTone }>> = {
  waiting: { label: 'Waiting', tone: 'neutral' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Stopped here', tone: 'danger' },
};

/** The steps of a publish, exactly as far as the server says they are. */
export function CampaignProgress({ progress }: Pick<Campaign, 'progress'>) {
  const done = progress.filter(({ status }) => status === 'done').length;
  return (
    <Card>
      <CardHeader
        title="Progress"
        description={`${String(done)} of ${String(progress.length)} steps done.`}
      />
      <ol aria-label="Publishing steps" className="flex flex-col divide-y divide-stroke">
        {progress.map(({ step, status }, index) => (
          <li key={step} className="flex items-center justify-between gap-3 py-2.5">
            <span
              className={cx('text-body', status === 'waiting' ? 'text-fg-muted' : 'text-fg')}
            >{`${String(index + 1)}. ${PUBLISH_STEP_LABELS[step]}`}</span>
            <Badge tone={STEP_BADGES[status].tone}>{STEP_BADGES[status].label}</Badge>
          </li>
        ))}
      </ol>
    </Card>
  );
}
