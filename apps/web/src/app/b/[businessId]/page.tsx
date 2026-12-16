import type { Metadata } from 'next';
import { BusinessHome } from './business-home';

export const metadata: Metadata = { title: 'Home' };

export default function BusinessHomePage() {
  return <BusinessHome />;
}
