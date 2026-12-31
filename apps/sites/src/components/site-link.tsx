/**
 * Every link on a customer site goes through here. The snapshot's links were checked when they were saved; they are
 * checked again (`isSafeHref`) so a link that is not http(s), mailto, tel or a path on this site never becomes an `href`.
 * Links to other sites carry `rel="noopener noreferrer"`.
 */
import type { ReactNode } from 'react';
import { isSafeHref } from '@marketing-os/contracts';

export function SiteLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  if (!isSafeHref(href)) return <span className={className}>{children}</span>;
  const external = /^https?:/i.test(href);
  return (
    <a href={href} className={className} rel={external ? 'noopener noreferrer' : undefined}>
      {children}
    </a>
  );
}
