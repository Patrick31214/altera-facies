import 'server-only';

export interface TimeZoneGroup {
  readonly label: string;
  readonly options: readonly { value: string; label: string }[];
}

const REGIONS = [
  'America',
  'Europe',
  'Africa',
  'Asia',
  'Atlantic',
  'Australia',
  'Indian',
  'Pacific',
  'Antarctica',
  'Arctic',
] as const;

function offsetOf(timeZone: string, at: Date): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName');
  const raw = part?.value ?? 'GMT';
  return raw === 'GMT' ? 'UTC' : raw.replace('GMT', 'UTC');
}

/**
 * Every IANA time zone the server accepts (the API validates against the same list), grouped by
 * region, labelled "São Paulo (UTC-03:00)". Computed on the server so the list matches the API.
 */
export function timeZoneGroups(
  regionLabels: Record<(typeof REGIONS)[number] | 'other', string>,
): TimeZoneGroup[] {
  const now = new Date();
  const zones = Intl.supportedValuesOf('timeZone');
  const groups = new Map<string, { value: string; label: string }[]>();
  for (const zone of zones) {
    const [region = '', ...rest] = zone.split('/');
    const key = (REGIONS as readonly string[]).includes(region) && rest.length ? region : 'other';
    const city = (rest.length ? rest.join(' / ') : zone).replace(/_/g, ' ');
    const list = groups.get(key) ?? [];
    list.push({ value: zone, label: `${city} (${offsetOf(zone, now)})` });
    groups.set(key, list);
  }
  return [...REGIONS, 'other' as const]
    .filter((r) => groups.has(r))
    .map((r) => ({
      label: regionLabels[r],
      options: (groups.get(r) ?? []).sort((a, b) => a.label.localeCompare(b.label)),
    }));
}
