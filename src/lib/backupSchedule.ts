// Monday 10 AM in Asia/Kolkata (UTC+05:30), starting with the agreed first reminder.
const FIRST = Date.UTC(2026, 11, 28, 4, 30);
const WEEK = 7 * 24 * 60 * 60 * 1000;

export function backupSchedule(now: number, completed: number) {
  const cycle = FIRST + Math.floor((now - FIRST) / WEEK) * WEEK;
  const done = cycle >= FIRST && completed === cycle;
  return { cycle, done, due: now >= FIRST && !done, next: Math.max(FIRST, cycle + WEEK) };
}
