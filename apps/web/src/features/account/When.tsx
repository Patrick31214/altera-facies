import { formatDateTime, relativeTime } from './format';

/** A relative time ("há 5 minutos") with the exact date and time on hover and for assistive tech. */
export function When({
  iso,
  now,
  locale,
  timeZone,
}: {
  iso: string;
  now: number;
  locale: string;
  timeZone: string;
}) {
  const exact = formatDateTime(iso, locale, timeZone);
  return (
    <time dateTime={iso} title={exact}>
      {relativeTime(iso, now, locale)}
    </time>
  );
}
