import type { Metadata } from 'next';
import { AppShell } from '@/components/shell/app-shell';
import { Badge, Card, CardHeader, PageHeader } from '@/components/ui';
import { MODULES } from '@/config/modules';

export const metadata: Metadata = {
  title: 'Dashboard',
};

/** Placeholder home. Day 2 moves the app under /b/{businessId}/… with the real sidebar. */
export default function HomePage() {
  return (
    <AppShell>
      <PageHeader
        title="Dashboard"
        description="Placeholder for the Marketing OS home. Module screens are built from Day 2 onwards."
      />
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {MODULES.map((module) => (
          <li key={module.id}>
            <Card className="h-full">
              <CardHeader
                title={module.name}
                description={`Module ${module.priority}`}
                actions={<Badge>Not built yet</Badge>}
                className="mb-0"
              />
            </Card>
          </li>
        ))}
      </ul>
    </AppShell>
  );
}
