import { DOCUMENT_TEMPLATES } from '@af/core';
import type { SeedContext } from './types';

/**
 * Consent templates, e-signature (patients: OTP; professionals: ICP-Brasil) and PDF/A documents:
 * development data. Installs every built-in pt-BR template for the development organization
 * (linked to its procedures by category). No document is issued here: issuing renders and stores
 * a file, which seeds never do.
 */
export async function seed(ctx: SeedContext): Promise<void> {
  const tenant = { orgId: ctx.orgId, clinicId: ctx.clinics.centro };
  const installed: Record<string, string> = {};
  for (const t of DOCUMENT_TEMPLATES) {
    const row = await ctx.run<{ id: string }>('documents.templates.install', { templateKey: t.key, locale: 'pt-BR' }, tenant, ctx.actors.owner);
    installed[t.key] = row.id;
  }
  Object.assign(ctx.data, { documentTemplates: installed });
}
