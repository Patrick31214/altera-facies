import { BRAND_NAME, brandSlug } from '@af/config/brand';
import pino, { type Logger } from 'pino';

/** Structured JSON logs; secrets, cookies and tokens are redacted. */
export function createLogger(level: string, service: string): Logger {
  return pino({
    level,
    base: { service: `${brandSlug(BRAND_NAME)}-${service}` },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
        '*.refreshToken',
        '*.accessToken',
        '*.code',
      ],
      censor: '[redacted]',
    },
  });
}
