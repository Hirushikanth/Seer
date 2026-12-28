// Calendar helpers for the accounts module (card nextDueDate clamping).
// The current month is taken from the user's local today.

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

// Clamps dueDay to the end of the month that contains todayIso (YYYY-MM-DD).
export function nextDueDateForMonth(dueDay: number, todayIso: string): string {
  const year = Number(todayIso.slice(0, 4));
  const month = Number(todayIso.slice(5, 7));
  const lastDay = daysInMonth(year, month);
  const day = Math.min(dueDay, lastDay);
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}
