'use client';

import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { useBusiness } from '@/components/business/business-context';
import { MODULES } from '@/config/modules';

/** Business home: the module screens arrive from Week 2; until then each shows "coming soon". */
export function BusinessHome() {
  const { business } = useBusiness();
  return (
    <>
      <PageHeader
        title={business.name}
        description="Your marketing modules. Each one opens here as it is built."
      />
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {MODULES.map((module) => (
          <li key={module.id}>
            <Card className="h-full">
              <CardHeader
                title={module.name}
                description={`Module ${module.priority}`}
                actions={<Badge>Coming soon</Badge>}
                className="mb-0"
              />
            </Card>
          </li>
        ))}
      </ul>
    </>
  );
}
