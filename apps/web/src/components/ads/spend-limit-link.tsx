import type { Route } from 'next';
import Link from 'next/link';

export function SpendLimitLink({ businessId }: { businessId: string }) {
  return (
    <p className="mt-1">
      <Link
        href={`/b/${businessId}/settings/connections` as Route}
        className="font-semibold text-brand hover:text-brand-hover"
      >
        Open the monthly spend limit
      </Link>
    </p>
  );
}
