/** Shape of one country of the catalog (data.generated.ts). */
export interface CountryRecord {
  /** ISO 3166-1 alpha-2. */
  readonly code: string;
  readonly continent: 'AF' | 'AN' | 'AS' | 'EU' | 'NA' | 'OC' | 'SA';
  /** ISO 4217 currency used in daily commerce. */
  readonly currency: string;
  /** Every legal-tender currency (the first is `currency`). */
  readonly currencies: readonly string[];
  /** BCP 47 tags of the country's languages (e.g. "pt-BR"). */
  readonly languages: readonly string[];
  /** IANA time zones; the first is the default for new organizations and clinics. */
  readonly timeZones: readonly string[];
  /** ITU calling codes (E.164 country codes). */
  readonly callingCodes: readonly number[];
  readonly address: AddressFormat;
}

/**
 * Address metadata (Google's libaddressinput format). Format tokens: %N name, %O organization,
 * %A street lines, %D district (dependent locality), %C city, %S region (state/province),
 * %Z postal code, %X sorting code, %n new line.
 */
export interface AddressFormat {
  readonly format: string;
  readonly latinFormat: string | null;
  /** Required field tokens, e.g. "ACSZ". */
  readonly required: string;
  /** Fields written in upper case on envelopes. */
  readonly uppercase: string;
  /** Regular expression (whole value) for postal codes, or null when the country has none. */
  readonly postalCodePattern: string | null;
  readonly postalCodeExamples: readonly string[];
  /** Label kind: postal, zip, pin, eircode. */
  readonly postalCodeLabel: string;
  /** Label kind: state, province, region, prefecture, county, district, department, emirate, island, oblast, parish, area, do_si. */
  readonly regionLabel: string;
  /** Label kind: city, district, post_town, suburb. */
  readonly cityLabel: string;
  /** Label kind: suburb, district, neighborhood, village_township, townland. */
  readonly districtLabel: string;
  /** Subdivisions: [key stored in addresses, local name, latin name?, ISO 3166-2 suffix?]. */
  readonly regions: readonly (readonly [string, string, string?, string?])[];
}
