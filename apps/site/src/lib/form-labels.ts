import type { SiteMessageKey } from '@/i18n';

/** Texts the waitlist form needs, resolved on the server (the client bundle carries no catalog). */
export const FORM_KEYS = [
  'form.title',
  'form.subtitle',
  'form.name',
  'form.email',
  'form.profession',
  'form.professionPlaceholder',
  'form.clinic',
  'form.phone',
  'form.country',
  'form.privacyLink',
  'form.marketing',
  'form.website',
  'form.submit',
  'form.sending',
  'form.referred',
  'form.err.required',
  'form.err.email',
  'form.err.name',
  'form.err.phone',
  'form.err.privacy',
  'form.err.generic',
  'form.err.rate',
  'form.errors',
  'form.done.title',
  'form.done.again',
  'prof.dentist',
  'prof.doctor',
  'prof.biomedical',
  'prof.pharmacist',
  'prof.nurse',
  'prof.course',
  'prof.other',
] as const satisfies readonly SiteMessageKey[];

export type FormKey = (typeof FORM_KEYS)[number];

export type FormLabels = Record<FormKey, string> & {
  /** "Li e aceito a {link}…" split around the link. */
  privacyBefore: string;
  privacyAfter: string;
  /** "Enviamos um link para {email}…" split around the e-mail. */
  doneBefore: string;
  doneAfter: string;
};
