import { type SearchParams, first, type HelpParams } from './shared';

export function helpParamsOf(sp: SearchParams): HelpParams {
  const q = first(sp.q).trim().slice(0, 200);
  const tema = first(sp.tema);
  return { q, categoryId: /^[0-9a-f-]{36}$/i.test(tema) ? tema : null };
}
