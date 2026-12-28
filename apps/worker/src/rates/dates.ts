// UTC calendar-date helpers (YYYY-MM-DD) shared by the provider and fetch job.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function utcDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(isoDate: string, delta: number): string {
  if (!isIsoDate(isoDate)) throw new Error(`invalid ISO date: ${isoDate}`);
  const [year, month, day] = isoDate.split('-').map(Number) as [number, number, number];
  const result = new Date(Date.UTC(year, month - 1, day) + delta * MS_PER_DAY);
  return result.toISOString().slice(0, 10);
}
