import { auth } from '@clerk/nextjs/server';
import { BusinessFrame } from '@/components/business/business-frame';

/** Every business page: /b/{businessId}/… (D5). The ID is passed on, never stored. */
export default async function BusinessLayout({ children, params }: LayoutProps<'/b/[businessId]'>) {
  await auth.protect();
  const { businessId } = await params;
  return <BusinessFrame businessId={businessId}>{children}</BusinessFrame>;
}
