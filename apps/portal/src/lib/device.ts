/** The kind of device a user agent describes ("iPhone", "Android"…), for naming a passkey. */
export function deviceName(userAgent: string): string | null {
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/Android/.test(userAgent)) return 'Android';
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'Mac';
  if (/Windows/.test(userAgent)) return 'Windows';
  if (/Linux|CrOS/.test(userAgent)) return 'Linux';
  return null;
}

/** "HH:MM" for a time input, or null when it is not a valid 24-hour time. */
export function validTime(value: string): string | null {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}
