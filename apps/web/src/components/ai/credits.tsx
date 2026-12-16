import { cx } from '@/lib/cx';
import { formatCredits, NO_VALUE } from '@/lib/format';
import { finiteOrNull } from './usage';

export type CreditsProps = {
  value: number | null | undefined;
  locale: string;
  /** Extra classes for the number (for example a larger size). */
  valueClassName?: string;
};

/**
 * "1,760 credits": the number strong, the unit subtle. A missing or invalid value shows a dash on
 * its own (never "— credits"), read out as "Not available".
 */
export function Credits({ value, locale, valueClassName }: CreditsProps) {
  const number = finiteOrNull(value);
  if (number === null) {
    return (
      <>
        <span aria-hidden="true" className={cx('font-semibold text-fg', valueClassName)}>
          {NO_VALUE}
        </span>
        <span className="sr-only">Not available</span>
      </>
    );
  }
  return (
    <>
      <span className={cx('font-semibold text-fg', valueClassName)}>
        {formatCredits(number, locale)}
      </span>
      <span className="text-fg-subtle"> credits</span>
    </>
  );
}
