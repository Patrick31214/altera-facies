/** The Pagar.me connection form of /financeiro/recebimentos/conectar/pagarme (text as typed; money in cents). */
export interface PagarmeForm {
  email: string;
  holderName: string;
  holderDocument: string;
  bank: string;
  branchNumber: string;
  branchCheckDigit: string;
  accountNumber: string;
  accountCheckDigit: string;
  type: 'checking' | 'savings';
  repName: string;
  repDocument: string;
  repEmail: string;
  repBirthdate: string;
  repIncome: number | null;
  repOccupation: string;
  repPhone: string;
  revenue: number | null;
}

export const EMPTY_PAGARME_FORM: PagarmeForm = {
  email: '',
  holderName: '',
  holderDocument: '',
  bank: '',
  branchNumber: '',
  branchCheckDigit: '',
  accountNumber: '',
  accountCheckDigit: '',
  type: 'checking',
  repName: '',
  repDocument: '',
  repEmail: '',
  repBirthdate: '',
  repIncome: null,
  repOccupation: '',
  repPhone: '',
  revenue: null,
};

const digits = (s: string) => s.replace(/\D/g, '');

/** The body of `POST /org/payments/accounts` for Pagar.me (documents sent as digits only). */
export function pagarmeRequest(f: PagarmeForm) {
  return {
    provider: 'pagarme' as const,
    email: f.email,
    pagarme: {
      bankAccount: {
        holderName: f.holderName,
        holderDocument: digits(f.holderDocument),
        bank: f.bank,
        branchNumber: f.branchNumber,
        branchCheckDigit: f.branchCheckDigit || null,
        accountNumber: f.accountNumber,
        accountCheckDigit: f.accountCheckDigit,
        type: f.type,
      },
      representative: {
        name: f.repName,
        document: digits(f.repDocument),
        email: f.repEmail,
        birthdate: f.repBirthdate,
        monthlyIncome: f.repIncome ?? 0,
        occupation: f.repOccupation,
        phone: f.repPhone,
      },
      annualRevenue: f.revenue ?? 0,
    },
  };
}

/**
 * Where the API reports a validation error for each field of the form: the dotted path of the
 * field's value in the request body (`details.fields` of a `validation_failed` error).
 */
export const PAGARME_ERROR_PATH: Readonly<Record<keyof PagarmeForm, string>> = {
  email: 'email',
  holderName: 'pagarme.bankAccount.holderName',
  holderDocument: 'pagarme.bankAccount.holderDocument',
  bank: 'pagarme.bankAccount.bank',
  branchNumber: 'pagarme.bankAccount.branchNumber',
  branchCheckDigit: 'pagarme.bankAccount.branchCheckDigit',
  accountNumber: 'pagarme.bankAccount.accountNumber',
  accountCheckDigit: 'pagarme.bankAccount.accountCheckDigit',
  type: 'pagarme.bankAccount.type',
  repName: 'pagarme.representative.name',
  repDocument: 'pagarme.representative.document',
  repEmail: 'pagarme.representative.email',
  repBirthdate: 'pagarme.representative.birthdate',
  repIncome: 'pagarme.representative.monthlyIncome',
  repOccupation: 'pagarme.representative.occupation',
  repPhone: 'pagarme.representative.phone',
  revenue: 'pagarme.annualRevenue',
};
