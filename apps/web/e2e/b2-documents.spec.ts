import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { DEV, expect, signIn, test, unique } from './fixtures';

/**
 * Documents and e-signature, end to end: the templates page and a template over it; a document
 * issued from the patient record (sheet with its own URL), sent for signature by e-mail; the
 * patient's public page on a phone (code by e-mail, reading, signing, download); the document
 * then shows the patient's signature, the evidence and a valid PAdES seal.
 *
 * The patient's signature needs the platform seal (DOCUMENT_SEAL_P12_BASE64 on the API): without
 * it the clinic sees the clear refusal and the signing part is skipped. The ICP-Brasil part needs
 * a PSC and is covered by packages/core/test/documents-icp.test.ts against a fake PSC.
 */
test.describe.configure({ mode: 'serial' });

const MAIL_DIR =
  process.env.MAIL_OUTBOX_DIR ?? fileURLToPath(new URL('../../../.tmp/mail/', import.meta.url));

interface Mail {
  to: string;
  subject: string;
  text: string;
  kind: string;
}

async function waitForMail(to: string, kind: string, after: number, match: RegExp): Promise<Mail> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (existsSync(MAIL_DIR)) {
      const names = readdirSync(MAIL_DIR)
        .filter((n) => n.endsWith('.json') && Number.parseInt(n, 10) >= after - 1_000)
        .sort()
        .reverse();
      for (const name of names) {
        const mail = JSON.parse(readFileSync(join(MAIL_DIR, name), 'utf8')) as Mail;
        if (mail.kind === kind && mail.to.toLowerCase() === to.toLowerCase() && match.test(mail.text))
          return mail;
      }
    }
    if (Date.now() > deadline) throw new Error(`no ${kind} e-mail for ${to} in ${MAIL_DIR}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** A valid CPF (check digits computed), unique enough for a test run. */
function cpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (new Set(d).size === 1) d[0] = (d[0]! + 1) % 10;
  const digit = (base: number[]) => {
    const sum = base.reduce((s, n, i) => s + n * (base.length + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  d.push(digit(d));
  d.push(digit(d));
  return d.join('');
}

async function tenantHeaders(page: Page) {
  const res = await page.request.get('/v1/auth/session');
  expect(res.ok()).toBeTruthy();
  const session = (await res.json()) as {
    memberships: {
      organizationId: string;
      organizationName: string;
      clinics: { id: string; name: string }[];
    }[];
  };
  const m = session.memberships.find((x) => x.organizationName === 'Clínica Aurora')!;
  const clinicId = m.clinics.find((c) => c.name === 'Aurora Centro')!.id;
  const url = new URL(page.url());
  await page.context().addCookies([
    { name: 'af_org', value: m.organizationId, domain: url.hostname, path: '/' },
    { name: 'af_clinic', value: clinicId, domain: url.hostname, path: '/' },
  ]);
  const csrf =
    (await page.context().cookies()).find((c) => c.name === '__Host-af_csrf' || c.name === 'af_csrf')
      ?.value ?? '';
  return {
    'x-csrf-token': decodeURIComponent(csrf),
    'x-org-id': m.organizationId,
    'x-clinic-id': clinicId,
    'content-type': 'application/json',
  };
}

const email = `paciente.${unique()}@example.com`;
const patientName = `Bianca Assina ${unique()}`;
let patientId = '';
let documentUrl = '';
let sealAvailable = false;

test('the templates page lists the installed templates and opens one over the page', async ({ page }) => {
  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto('/documentos/modelos');
  await expect(page.getByRole('heading', { name: 'Modelos de documentos', level: 1 })).toBeVisible();
  const link = page.getByRole('link', { name: /Autorização de uso de imagem/ }).first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/documentos\/modelos\/[0-9a-f-]{36}$/);
  const sheet = page.getByRole('dialog', { name: 'Modelo de documento' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Título do documento')).toHaveValue('Autorização de uso de imagem');
  await expect(sheet.getByRole('button', { name: /Publicar versão/ })).toBeDisabled();
  // Closing returns to the list, exactly where it was.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/documentos\/modelos$/);
});

test('issues a document from the record and sends it for signature by e-mail', async ({ page }) => {
  await signIn(page, DEV.owner);
  const headers = await tenantHeaders(page);
  const created = await page.request.post('/v1/patients', {
    headers,
    data: {
      fullName: patientName,
      birthDate: '1991-07-20',
      contacts: [{ kind: 'email', value: email, isPrimary: true }],
      documents: [{ country: 'BR', type: 'br.cpf', value: cpf() }],
    },
  });
  expect(created.ok()).toBeTruthy();
  patientId = ((await created.json()) as { id: string }).id;

  await page.goto(`/pacientes/${patientId}?aba=documentos`);
  await expect(page.getByText('Nenhum documento emitido para este paciente.')).toBeVisible();
  await page.getByRole('link', { name: 'Emitir documento' }).click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/documentos/novo`));
  const sheet = page.getByRole('dialog', { name: 'Emitir documento' });
  await sheet.getByRole('radio', { name: /Autorização de uso de imagem/ }).click();
  await sheet.getByRole('button', { name: 'Emitir', exact: true }).click();

  // The new document opens in place of the issue sheet.
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}/documentos/[0-9a-f-]{36}`));
  await expect(page.getByText('Documento emitido', { exact: true })).toBeVisible();
  const doc = page.getByRole('dialog', { name: 'Documento' });
  await expect(doc.getByRole('heading', { name: 'Autorização de uso de imagem' })).toBeVisible();
  await expect(doc.getByText(patientName).first()).toBeVisible();
  documentUrl = new URL(page.url()).pathname;
  const documentId = documentUrl.split('/').pop()!;

  const detail = (await (await page.request.get(`/v1/documents/${documentId}`, { headers })).json()) as {
    capabilities: { seal: { available: boolean } };
  };
  sealAvailable = detail.capabilities.seal.available;
  if (!sealAvailable) {
    // Never a fake signature: the clinic sees why no link can be sent.
    await expect(doc.getByText(/A assinatura eletrônica não está configurada neste servidor/)).toBeVisible();
    return;
  }
  await doc.getByRole('radio', { name: /E-mail/ }).click();
  await doc.getByRole('button', { name: 'Enviar para assinatura' }).click();
  await expect(page.getByText('Link enviado por E-mail', { exact: true }).first()).toBeVisible();
  await expect(doc.getByText('Pendente')).toBeVisible();

  // Closing the document returns to the record's Documents tab, where it waits for the patient.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId}\\?aba=documentos`));
  await expect(page.getByRole('link', { name: /Autorização de uso de imagem/ })).toContainText(
    'Aguardando o paciente',
  );
});

test('the patient signs on a phone: code by e-mail, reading, acceptance, download', async ({ browser }) => {
  test.skip(
    !patientId || !sealAvailable,
    'needs the document from the previous test and the platform seal configured on the API',
  );
  const started = Date.now() - 60_000;
  const linkMail = await waitForMail(email, 'notification', started, /\/assinar\//);
  const url = new URL(/https?:\/\/\S+\/assinar\/[\w-]{43}/.exec(linkMail.text)![0]);

  // A fresh phone-sized context without the clinic's session: the link is the access.
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'pt-BR',
  });
  const page = await phone.newPage();
  await page.goto(url.pathname);
  await expect(page.getByRole('heading', { name: 'Autorização de uso de imagem' })).toBeVisible();
  await expect(page.getByText(/Olá, Bianca!/)).toBeVisible();

  const asked = Date.now();
  await page.getByRole('button', { name: 'Enviar código' }).click();
  await expect(page.getByText(/Enviamos um código para/)).toBeVisible();
  const codeMail = await waitForMail(email, 'security_notice', asked, /\d{6}/);
  const code = /(\d{6})/.exec(codeMail.text)![1]!;

  // A wrong code is refused and counted.
  await page.getByLabel('Código de 6 dígitos').fill(code === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText(/Código incorreto. Restam 4 tentativas./)).toBeVisible();

  await page.getByLabel('Código de 6 dígitos').fill(code);
  await page.getByRole('button', { name: 'Confirmar' }).click();
  const reading = page.getByRole('article', { name: 'Documento para ler' });
  await expect(reading).toBeVisible();
  await expect(reading.getByText(patientName).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assinar', exact: true })).toBeDisabled();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Assinar', exact: true }).click();
  await expect(page.getByText('Documento assinado.')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Baixar o documento assinado' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/assinado\.pdf$/);

  // The link is single use: opening it again shows it was signed.
  await page.goto(url.pathname);
  await expect(page.getByText(/Este documento já foi assinado em/)).toBeVisible();
  await phone.close();
});

test('the clinic sees the signature, the evidence and a valid seal', async ({ page }) => {
  test.skip(!documentUrl || !sealAvailable, 'needs the signed document from the previous tests');
  await signIn(page, DEV.owner);
  await tenantHeaders(page);
  await page.goto(`${documentUrl}?aba=documentos`);
  const doc = page.getByRole('dialog', { name: 'Documento' });
  await expect(doc.getByText(/Assinado pelo paciente em/).first()).toBeVisible();
  await doc.getByRole('button', { name: 'Ver evidências da assinatura' }).click();
  await expect(doc.getByText('Evidências registradas')).toBeVisible();
  // The masked address shows in the signer's details and in the evidence trail (code sent to …).
  await expect(doc.locator('dd').filter({ hasText: email.replace(/^(.).*@/, '$1•••@') })).toBeVisible();
  await doc.getByRole('button', { name: 'Verificar assinaturas' }).click();
  await expect(doc.getByText(/Arquivo íntegro: 1 de 1 assinaturas válidas/)).toBeVisible();

  // The consent recorded by the signature points back to the document.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'Ver documento assinado' }).first()).toBeVisible();
});

test('an unknown signing link says so without revealing anything', async ({ page }) => {
  await page.goto(`/assinar/${'A'.repeat(43)}`);
  await expect(page.getByText(/Link inválido/)).toBeVisible();
});
