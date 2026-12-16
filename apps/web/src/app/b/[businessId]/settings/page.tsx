import type { Metadata } from 'next';
import { BusinessSettingsForm } from './business-settings-form';

export const metadata: Metadata = { title: 'Business settings' };

export default function BusinessSettingsPage() {
  return <BusinessSettingsForm />;
}
