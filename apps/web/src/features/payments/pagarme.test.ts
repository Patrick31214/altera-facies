import { describe, expect, it } from 'vitest';
import { EMPTY_PAGARME_FORM, PAGARME_ERROR_PATH, pagarmeRequest, type PagarmeForm } from './pagarme';

const at = (body: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], body);

describe('Pagar.me connection form', () => {
  const filled: PagarmeForm = {
    email: 'financeiro@aurora.test',
    holderName: 'Clínica Aurora Estética Ltda',
    holderDocument: '11.222.333/0001-81',
    bank: '341',
    branchNumber: '1234',
    branchCheckDigit: '5',
    accountNumber: '123456',
    accountCheckDigit: '7',
    type: 'savings',
    repName: 'Marina Alves',
    repDocument: '529.982.247-25',
    repEmail: 'marina@aurora.test',
    repBirthdate: '10/04/1985',
    repIncome: 2_000_000,
    repOccupation: 'Cirurgiã-dentista',
    repPhone: '+55 11 98888-7777',
    revenue: 120_000_000,
  };

  it('sends documents as digits and money as integer cents', () => {
    const body = pagarmeRequest(filled);
    expect(body.pagarme.bankAccount.holderDocument).toBe('11222333000181');
    expect(body.pagarme.representative.document).toBe('52998224725');
    expect(body.pagarme.representative.monthlyIncome).toBe(2_000_000);
    expect(body.pagarme.annualRevenue).toBe(120_000_000);
    const empty = pagarmeRequest(EMPTY_PAGARME_FORM);
    expect(empty.pagarme.bankAccount.branchCheckDigit).toBeNull();
    expect(empty.pagarme.representative.monthlyIncome).toBe(0);
    expect(empty.pagarme.annualRevenue).toBe(0);
  });

  it('maps every field to the path where the API reports its validation error (the value’s path in the body)', () => {
    // Regression: the sheet looked errors up as `pagarme.<field>`, while the API reports
    // `pagarme.bankAccount.<field>` / `pagarme.representative.<field>`, so no field was ever marked.
    const body = pagarmeRequest(filled);
    const expected: Record<keyof PagarmeForm, unknown> = {
      ...filled,
      holderDocument: '11222333000181',
      repDocument: '52998224725',
    };
    for (const key of Object.keys(EMPTY_PAGARME_FORM) as (keyof PagarmeForm)[]) {
      expect(at(body, PAGARME_ERROR_PATH[key]), key).toBe(expected[key]);
    }
    expect(PAGARME_ERROR_PATH.holderName).toBe('pagarme.bankAccount.holderName');
    expect(PAGARME_ERROR_PATH.repBirthdate).toBe('pagarme.representative.birthdate');
  });
});
