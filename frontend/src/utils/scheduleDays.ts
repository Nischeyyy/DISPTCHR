export function startOfDay(date: Date): Date {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return day;
}

export function addDays(date: Date, count: number): Date {
  const day = new Date(date);
  day.setDate(day.getDate() + count);
  return startOfDay(day);
}

export function moveMonth(date: Date, delta: number): Date {
  const last = new Date(date.getFullYear(), date.getMonth() + delta + 1, 0);
  last.setDate(Math.min(date.getDate(), last.getDate()));
  return last;
}

// Calendar boundaries are local midnights. Adding 24 hours would skip or
// repeat a date across clock changes. Never walk outside the requested view.
export function groupScheduleDays<T extends { start: string; end: string }>(
  shifts: readonly T[], from: Date, until: Date,
) {
  const groups = new Map<number, T[]>();
  for (const shift of [...shifts].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const start = Math.max(Date.parse(shift.start), from.getTime());
    const end = Math.min(Date.parse(shift.end), until.getTime());
    if (!(start < end)) continue;
    for (let day = startOfDay(new Date(start)); day.getTime() < end; day = addDays(day, 1)) {
      const key = day.getTime();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(shift);
    }
  }
  return groups;
}
