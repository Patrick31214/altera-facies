/** Whole days and remaining hours until the launch (never negative); null without a launch date. */
export function countdown(launchAt: string | null, now: Date): { days: number; hours: number } | null {
  if (!launchAt) return null;
  const t = Date.parse(launchAt);
  if (!Number.isFinite(t)) return null;
  const ms = Math.max(0, t - now.getTime());
  const totalHours = Math.floor(ms / 3_600_000);
  return { days: Math.floor(totalHours / 24), hours: totalHours % 24 };
}
