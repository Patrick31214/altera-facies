/**
 * `pnpm --filter @af/core countries:generate` — regenerates src/countries/data.generated.ts, the
 * catalog of every ISO 3166-1 country, from open data packages (development dependencies only):
 *
 * - countries-list (MIT): ISO 3166-1 codes, currencies, languages, calling codes, continents;
 * - countries-and-timezones (MIT, IANA tz database): time zones per country;
 * - currency-codes (MIT, ISO 4217): currency numeric codes and minor units;
 * - @piplup/libaddressinput (Apache-2.0, Google's address metadata): address formats, required
 *   fields, postal-code patterns and examples, subdivisions and field labels.
 *
 * The output is a plain data module, so the runtime carries no dependency on these packages.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ct from 'countries-and-timezones';
import { countries as cl } from 'countries-list';
import cc from 'currency-codes';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** countries-list carries three codes that are not ISO 3166-1 (Ascension, Tristan da Cunha, Kosovo). */
const NOT_ISO = new Set(['AC', 'TA', 'XK']);

/** ISO 4217 fund and unit-of-account codes are never used to price or charge. */
const FUND_CODES = new Set(['CHE', 'CHW', 'USN', 'USS', 'BOV', 'CLF', 'COU', 'MXV', 'UYI', 'UYW', 'XSU', 'XUA', 'XDR']);

/** Currencies newer than the currency-codes release (ISO 4217 amendment 179: Caribbean guilder). */
const EXTRA_CURRENCIES: Record<string, { number: string; digits: number }> = { XCG: { number: '532', digits: 2 } };

/** The currency used in daily commerce where the ISO list carries more than one (Antarctica has none: research stations use USD). */
const PRIMARY_CURRENCY: Record<string, string> = { AQ: 'USD', PA: 'USD', CU: 'CUP', BT: 'BTN', LS: 'LSL', NA: 'NAD', HT: 'HTG', SV: 'USD', ZW: 'ZWG' };

/** The most populous zone of countries that span several, used as the default for new clinics. */
const PRIMARY_TIME_ZONE: Record<string, string> = {
  AR: 'America/Argentina/Buenos_Aires', AU: 'Australia/Sydney', BR: 'America/Sao_Paulo', CA: 'America/Toronto',
  CD: 'Africa/Kinshasa', CL: 'America/Santiago', CN: 'Asia/Shanghai', CY: 'Asia/Nicosia', DE: 'Europe/Berlin',
  EC: 'America/Guayaquil', ES: 'Europe/Madrid', FM: 'Pacific/Pohnpei', GL: 'America/Nuuk', ID: 'Asia/Jakarta',
  KI: 'Pacific/Tarawa', KZ: 'Asia/Almaty', MH: 'Pacific/Majuro', MN: 'Asia/Ulaanbaatar', MX: 'America/Mexico_City',
  MY: 'Asia/Kuala_Lumpur', NZ: 'Pacific/Auckland', PF: 'Pacific/Tahiti', PG: 'Pacific/Port_Moresby', PT: 'Europe/Lisbon',
  RU: 'Europe/Moscow', UA: 'Europe/Kyiv', UM: 'Pacific/Wake', US: 'America/New_York', UZ: 'Asia/Tashkent',
  PS: 'Asia/Gaza', AQ: 'Pacific/Auckland', UY: 'America/Montevideo', PY: 'America/Asuncion', GB: 'Europe/London',
  FR: 'Europe/Paris', NL: 'Europe/Amsterdam', DK: 'Europe/Copenhagen', NO: 'Europe/Oslo', IT: 'Europe/Rome',
};

interface GoogleRegion {
  fmt?: string;
  lfmt?: string;
  require?: string;
  upper?: string;
  zip?: string;
  zipex?: string;
  zip_name_type?: string;
  state_name_type?: string;
  locality_name_type?: string;
  sublocality_name_type?: string;
  sub_keys?: string;
  sub_names?: string;
  sub_lnames?: string;
  sub_isoids?: string;
  languages?: string;
  lang?: string;
}

async function loadAddressData(): Promise<(key: string) => GoogleRegion | null> {
  const dist = dirname(require.resolve('@piplup/libaddressinput'));
  const chunk = readdirSync(dist).find((f) => f.endsWith('.js') && readFileSync(join(dist, f), 'utf8').includes('function getRegionData('));
  if (!chunk) throw new Error('address metadata not found in @piplup/libaddressinput');
  const mod = (await import(pathToFileURL(join(dist, chunk)).href)) as { getRegionData: (key: string) => string };
  return (key) => {
    const raw = mod.getRegionData(key);
    return raw ? (JSON.parse(raw) as GoogleRegion) : null;
  };
}

function isKnownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function currencyInfo(code: string): { number: string; digits: number } | null {
  const extra = EXTRA_CURRENCIES[code];
  if (extra) return extra;
  const c = cc.code(code);
  return c ? { number: c.number, digits: c.digits } : null;
}

async function main() {
  const address = await loadAddressData();
  const defaults = address('ZZ') ?? {};
  const codes = Object.keys(cl).filter((c) => !NOT_ISO.has(c)).sort();
  if (codes.length !== 249) throw new Error(`expected 249 ISO 3166-1 codes, got ${codes.length}`);

  const currencies = new Map<string, { number: string; digits: number }>();
  const rows: string[] = [];
  for (const code of codes) {
    const c = cl[code as keyof typeof cl];
    const tradable = c.currency.filter((x) => !FUND_CODES.has(x) && currencyInfo(x));
    const currency = PRIMARY_CURRENCY[code] ?? tradable[0];
    if (!currency) throw new Error(`${code}: no currency`);
    for (const x of new Set([currency, ...tradable])) currencies.set(x, currencyInfo(x)!);
    const tz = ct.getCountry(code)?.timezones ?? [];
    const timeZones: string[] = tz.length ? [...tz] : ['UTC'];
    // The tz data folds link zones (e.g. Europe/Copenhagen → Europe/Berlin); the local name is still a valid IANA
    // zone and is what people expect to see, so it is kept (and listed) when the runtime knows it.
    const preferred = PRIMARY_TIME_ZONE[code];
    const defaultTz = preferred && (timeZones.includes(preferred) || isKnownZone(preferred)) ? preferred : timeZones[0]!;
    if (!timeZones.includes(defaultTz)) timeZones.unshift(defaultTz);
    const languages = [...new Set(c.languages.map((l) => `${l}-${code}`))];
    const g = address(code);
    const sub = (s: string | undefined) => (s ? s.split('~') : []);
    const keys = sub(g?.sub_keys);
    const names = sub(g?.sub_names);
    const lnames = sub(g?.sub_lnames);
    const isoids = sub(g?.sub_isoids);
    const regions = keys.map((k, i) => {
      const entry: [string, string, string?, string?] = [k, names[i] || k];
      if (lnames[i] || isoids[i]) entry.push(lnames[i] ?? '');
      if (isoids[i]) entry.push(isoids[i]);
      return entry;
    });
    const record = {
      code,
      continent: c.continent,
      currency,
      currencies: [...new Set([currency, ...tradable])],
      languages,
      timeZones: [defaultTz, ...timeZones.filter((t) => t !== defaultTz)],
      callingCodes: c.phone,
      address: {
        format: g?.fmt ?? defaults.fmt ?? '%N%n%O%n%A%n%C',
        latinFormat: g?.lfmt ?? null,
        required: g?.require ?? defaults.require ?? 'AC',
        uppercase: g?.upper ?? defaults.upper ?? 'C',
        postalCodePattern: g?.zip ?? null,
        postalCodeExamples: g?.zipex ? g.zipex.split(',') : [],
        postalCodeLabel: g?.zip_name_type ?? 'postal',
        regionLabel: g?.state_name_type ?? 'province',
        cityLabel: g?.locality_name_type ?? 'city',
        districtLabel: g?.sublocality_name_type ?? 'suburb',
        regions,
      },
    };
    rows.push(`  ${JSON.stringify(record)},`);
  }
  const currencyRows = [...currencies.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, i]) => `  ${code}: { numeric: '${i.number}', minorUnits: ${i.digits} },`);
  // Every active ISO 4217 currency, not only those of the catalog (prices may be set in any of them).
  for (const c of cc.data) {
    if (!currencies.has(c.code) && !FUND_CODES.has(c.code)) currencyRows.push(`  ${c.code}: { numeric: '${c.number}', minorUnits: ${c.digits} },`);
  }
  currencyRows.sort();
  const header = (what: string) => `// GENERATED by \`pnpm --filter @af/core countries:generate\` (packages/core/scripts/generate-countries.ts) — do not edit by hand.
// ${what}
`;
  const currencyModule = `${header('Source: currency-codes (MIT), the ISO 4217 list.')}
/** ISO 4217 currencies: numeric code and minor units (the exponent of \`amountCents\`, contracts.md §2). */
export const CURRENCY_DATA = {
${currencyRows.join('\n')}
} as const;

export type CurrencyCode = keyof typeof CURRENCY_DATA;
`;
  const out = `${header('Sources: countries-list (MIT), countries-and-timezones (MIT, IANA tz), Google address metadata via @piplup/libaddressinput (Apache-2.0). See src/countries/THIRD_PARTY.md.')}import type { CountryRecord } from './types';

/** Every ISO 3166-1 country (249). */
export const COUNTRY_DATA: readonly CountryRecord[] = [
${rows.join('\n')}
];
`;
  writeFileSync(join(here, '..', 'src', 'countries', 'data.generated.ts'), out);
  writeFileSync(join(here, '..', 'src', 'countries', 'currencies.generated.ts'), currencyModule);
  // The design system formats money in the browser with the same ISO 4217 exponents.
  writeFileSync(join(here, '..', '..', 'ui', 'src', 'lib', 'currencies.generated.ts'), currencyModule);
  console.log(`data.generated.ts: ${codes.length} countries, ${currencyRows.length} currencies`);
}

await main();
