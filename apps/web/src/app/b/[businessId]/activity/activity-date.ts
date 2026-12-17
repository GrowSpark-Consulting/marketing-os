/**
 * Converts a YYYY-MM-DD calendar date in `timezone` to the UTC ISO instant of its local
 * midnight (`offsetDays = 1` gives the exclusive `to` bound for the end of that local day).
 */
export function businessDateToUtcIso(
  dateStr: string,
  timezone: string,
  offsetDays = 0,
): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]) + offsetDays;
  const targetUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const probe = new Date(targetUtc);
  if (Number.isNaN(probe.getTime())) return undefined;

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(probe).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const offsetMs = asUtc - targetUtc;
  return new Date(targetUtc - offsetMs).toISOString();
}
