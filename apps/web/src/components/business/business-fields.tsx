'use client';

import { useSyncExternalStore } from 'react';

import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';

/** Defaults for a new business (the database defaults, a-business.prisma). */
export const BUSINESS_DEFAULTS = {
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  locale: 'en-IN',
} as const;

/** Display languages offered in V1. A business's current locale is always listed too. */
const LOCALES = [
  'en-IN',
  'hi-IN',
  'ta-IN',
  'te-IN',
  'kn-IN',
  'ml-IN',
  'mr-IN',
  'bn-IN',
  'gu-IN',
  'en-GB',
  'en-US',
] as const;

function withCurrent(values: readonly string[], current: string): string[] {
  return values.includes(current) ? [...values] : [current, ...values];
}

function supported(kind: 'timeZone' | 'currency'): readonly string[] {
  try {
    return Intl.supportedValuesOf(kind);
  } catch {
    return [];
  }
}

function localeLabel(locale: string): string {
  try {
    const names = new Intl.DisplayNames([locale], { type: 'language' });
    return `${names.of(locale) ?? locale} (${locale})`;
  } catch {
    return locale;
  }
}

function currencyLabel(code: string): string {
  try {
    return `${code} · ${new Intl.DisplayNames(['en'], { type: 'currency' }).of(code) ?? code}`;
  } catch {
    return code;
  }
}

const noSubscription = () => () => undefined;

/**
 * False on the server and while hydrating, true after. Node and the browser ship different ICU
 * data (Node lists Asia/Kolkata and SLE, Chrome Asia/Calcutta and SLL), so the Intl-built option
 * lists and labels are rendered only in the browser; before that each select shows its current value.
 */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

export type BusinessFormValues = {
  name: string;
  timezone: string;
  currency: string;
  locale: string;
};

export type BusinessFormErrors = Partial<Record<keyof BusinessFormValues, string>>;

/** Name, timezone, currency and display language of a business. */
export function BusinessFields({
  values,
  errors,
  disabled = false,
  onChange,
}: {
  values: BusinessFormValues;
  errors: BusinessFormErrors;
  disabled?: boolean;
  onChange: (values: BusinessFormValues) => void;
}) {
  const hydrated = useHydrated();
  const set = (key: keyof BusinessFormValues) => (value: string) => {
    onChange({ ...values, [key]: value });
  };
  const timezones = hydrated
    ? withCurrent(supported('timeZone'), values.timezone)
    : [values.timezone];
  const currencies = hydrated
    ? withCurrent(supported('currency'), values.currency)
    : [values.currency];
  const locales = hydrated ? withCurrent(LOCALES, values.locale) : [values.locale];

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <TextField
        className="sm:col-span-2"
        label="Business name"
        name="name"
        required
        maxLength={100}
        autoComplete="organization"
        value={values.name}
        error={errors.name}
        disabled={disabled}
        onChange={(event) => {
          set('name')(event.target.value);
        }}
      />
      <Select
        label="Timezone"
        name="timezone"
        hint="Used to show dates and to schedule posts and reports."
        value={values.timezone}
        error={errors.timezone}
        disabled={disabled}
        onChange={(event) => {
          set('timezone')(event.target.value);
        }}
      >
        {timezones.map((zone) => (
          <option key={zone} value={zone}>
            {zone.replaceAll('_', ' ')}
          </option>
        ))}
      </Select>
      <Select
        label="Currency"
        name="currency"
        hint="Budgets and spend are shown in this currency."
        value={values.currency}
        error={errors.currency}
        disabled={disabled}
        onChange={(event) => {
          set('currency')(event.target.value);
        }}
      >
        {currencies.map((code) => (
          <option key={code} value={code}>
            {hydrated ? currencyLabel(code) : code}
          </option>
        ))}
      </Select>
      <Select
        label="Language and region"
        name="locale"
        hint="How numbers and dates are written."
        value={values.locale}
        error={errors.locale}
        disabled={disabled}
        onChange={(event) => {
          set('locale')(event.target.value);
        }}
      >
        {locales.map((locale) => (
          <option key={locale} value={locale}>
            {hydrated ? localeLabel(locale) : locale}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** Field errors from a contract schema's failed safeParse (first message per field). */
export function fieldErrors<K extends string>(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Partial<Record<K, string>> {
  const errors: Partial<Record<string, string>> = {};
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && errors[key] === undefined) errors[key] = issue.message;
  }
  return errors;
}
