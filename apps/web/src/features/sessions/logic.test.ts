import { describe, expect, it } from 'vitest';
import { messagesFor, messagesTranslator } from '@/i18n';
import { BUILTIN_LABELS, checklistLabel } from './checklistLabels';
import {
  amountFromLot,
  applicationPayload,
  applicationProblems,
  checklistPayload,
  checklistRows,
  currentPhase,
  fromRecordApplication,
  intercurrenceLines,
  involvesFiller,
  lotChoices,
  lotUsable,
  missingRequired,
  newApplication,
  NEXT_STATUS,
  perPackage,
  phaseProgress,
  productLines,
  recordRegions,
  recordStates,
  savedItems,
  STATUS_NEEDS_REASON,
  withLot,
} from './logic';
import { addTemplateItem, moveTemplateItem, templateItemKey, type EditableItem } from './templateEdit';
import type { ClinicalRecord, RecordApplication, StockLot, TemplateItem } from './types';

const t = messagesTranslator(messagesFor('pt-BR'));

const lot = (over: Partial<StockLot> = {}): StockLot =>
  ({
    id: 'lot-1',
    code: 'JV-88231',
    productId: 'prod-filler',
    productName: 'Ácido hialurônico Lábios 1 ml',
    productKind: 'filler',
    status: 'active',
    expired: false,
    expiresOn: '2027-06-30',
    expiresAt: '2027-06-30T23:59:59Z',
    remaining: { value: 6, unit: 'ml' },
    quantityReceived: 6,
    packagesReceived: 6,
    ...over,
  }) as unknown as StockLot;

const tpl = (over: Partial<TemplateItem>): TemplateItem => ({ key: 'k', phase: 'before', label: null, required: false, position: 0, builtin: true, ...over });

describe('Clinical Checklist', () => {
  const template = [
    tpl({ key: 'consent_signed', required: true, position: 1 }),
    tpl({ key: 'anamnesis_reviewed', required: true, position: 0 }),
    tpl({ key: 'custom_allergy', label: 'Teste de alergia', builtin: false, position: 2 }),
    tpl({ key: 'asepsis_done', phase: 'during', required: true, position: 0 }),
  ];
  const checklist = {
    checklist_before: {
      items: [
        { key: 'anamnesis_reviewed', done: true, note: 'ok', by: 'u1', at: '2026-11-02T10:00:00Z' },
        { key: 'old_item', done: true },
        null,
        { done: true },
      ],
    },
  };

  it('reads the saved items of a phase and ignores malformed ones', () => {
    expect(savedItems(checklist, 'before').map((i) => i.key)).toEqual(['anamnesis_reviewed', 'old_item']);
    expect(savedItems(checklist, 'after')).toEqual([]);
    expect(savedItems({ checklist_before: { items: 'x' } }, 'before')).toEqual([]);
    expect(savedItems({ checklist_before: 3 }, 'before')).toEqual([]);
  });

  it('builds the rows in template order, then keeps items saved under an earlier template', () => {
    const rows = checklistRows(template, checklist, 'before');
    expect(rows.map((r) => [r.key, r.done, r.extra])).toEqual([
      ['anamnesis_reviewed', true, false],
      ['consent_signed', false, false],
      ['custom_allergy', false, false],
      ['old_item', true, true],
    ]);
    expect(rows[0]).toMatchObject({ note: 'ok', by: 'u1', at: '2026-11-02T10:00:00Z' });
    expect(rows[3]).toMatchObject({ note: '', by: null, at: null, required: false });
    expect(phaseProgress(rows)).toEqual({ done: 2, total: 4 });
    expect(missingRequired(rows).map((r) => r.key)).toEqual(['consent_signed']);
  });

  it('sends trimmed notes, null when empty', () => {
    const rows = checklistRows(template, checklist, 'before').map((r) => (r.key === 'consent_signed' ? { ...r, done: true, note: '  assinado  ' } : r));
    expect(checklistPayload(rows)).toEqual([
      { key: 'anamnesis_reviewed', done: true, note: 'ok' },
      { key: 'consent_signed', done: true, note: 'assinado' },
      { key: 'custom_allergy', done: false, note: null },
      { key: 'old_item', done: true, note: null },
    ]);
    expect(checklistPayload([{ ...rows[0]!, note: 'x'.repeat(600) }])[0]!.note).toHaveLength(500);
  });

  it('opens on the phase of the session', () => {
    expect(currentPhase('scheduled')).toBe('before');
    expect(currentPhase('in_progress')).toBe('during');
    expect(currentPhase('completed')).toBe('after');
    expect(currentPhase('cancelled')).toBe('before');
  });

  it('labels built-in items from the catalog and custom ones with their text', () => {
    for (const key of Object.keys(BUILTIN_LABELS)) expect(checklistLabel(t, { key, label: null })).not.toBe(key);
    expect(checklistLabel(t, { key: 'custom_allergy', label: 'Teste de alergia' })).toBe('Teste de alergia');
    expect(checklistLabel(t, { key: 'consent_signed', label: null })).toBe('Termo de consentimento assinado');
  });
});

describe('status steps', () => {
  it('follows the server table and asks a reason to cancel or mark a no-show', () => {
    expect(NEXT_STATUS.scheduled).toEqual(['in_progress', 'no_show', 'cancelled']);
    expect(NEXT_STATUS.in_progress).toEqual(['completed', 'cancelled']);
    expect(NEXT_STATUS.completed).toEqual([]);
    expect(STATUS_NEEDS_REASON.has('cancelled')).toBe(true);
    expect(STATUS_NEEDS_REASON.has('no_show')).toBe(true);
    expect(STATUS_NEEDS_REASON.has('completed')).toBe(false);
  });
});

describe('lots', () => {
  it('only offers active, unexpired lots with a balance as usable', () => {
    expect(lotUsable(lot())).toBe(true);
    expect(lotUsable(lot({ expired: true }))).toBe(false);
    expect(lotUsable(lot({ status: 'quarantined' as StockLot['status'] }))).toBe(false);
    expect(lotUsable(lot({ remaining: { value: 0, unit: 'ml' } }))).toBe(false);
  });

  it('lists usable lots first in FEFO order, then refused ones, for the kind', () => {
    const lots = [
      lot({ id: 'a', code: 'B', expiresOn: '2027-09-01' }),
      lot({ id: 'b', code: 'A', expiresOn: '2027-03-01' }),
      lot({ id: 'c', code: 'OLD', expiresOn: '2026-01-01', expired: true }),
      lot({ id: 'd', code: 'TX', productKind: 'toxin' }),
      lot({ id: 'e', code: 'A2', expiresOn: '2027-03-01' }),
    ];
    expect(lotChoices(lots, 'filler').map((l) => l.id)).toEqual(['b', 'e', 'a', 'c']);
    expect(lotChoices(lots, 'toxin').map((l) => l.id)).toEqual(['d']);
  });

  it('converts vials with the package size and refuses units that do not convert', () => {
    const hy = lot({ remaining: { value: 3, unit: 'vial' }, quantityReceived: 3, packagesReceived: 3 });
    expect(perPackage(lot())).toBe(1);
    expect(perPackage(lot({ packagesReceived: 0 }))).toBe(1);
    expect(perPackage(lot({ quantityReceived: 200, packagesReceived: 2 }))).toBe(100);
    expect(amountFromLot(lot(), 0.1, 'ml')).toBe(0.1);
    expect(amountFromLot(lot({ quantityReceived: 200, packagesReceived: 2, remaining: { value: 150, unit: 'U' } }), 1, 'vial')).toBe(100);
    expect(amountFromLot(hy, 1, 'vial')).toBe(1);
    expect(amountFromLot(lot(), 2, 'U')).toBeNull();
  });
});

describe('applications', () => {
  it('starts with the kind’s unit and takes the product and unit from the chosen lot', () => {
    const d = newApplication('a1', 'toxin');
    expect(d.unit).toBe('U');
    expect(newApplication('a2').productKind).toBe('filler');
    const picked = withLot(newApplication('a3', 'toxin'), lot());
    expect(picked).toMatchObject({ lotId: 'lot-1', lotCode: 'JV-88231', productId: 'prod-filler', productKind: 'filler', unit: 'ml' });
    const vial = withLot({ ...newApplication('a4'), unit: 'vial' }, lot());
    expect(vial.unit).toBe('vial');
    expect(withLot(picked, null)).toMatchObject({ lotId: null, lotCode: '', productId: null });
  });

  it('finds every problem before sending', () => {
    const base = newApplication('a1', 'filler');
    expect(applicationProblems(base, undefined)).toEqual(['region_required', 'quantity_required', 'lot_required']);
    const ok = { ...withLot(base, lot()), regionId: 'lips', quantity: 0.1 };
    expect(applicationProblems(ok, lot())).toEqual([]);
    expect(applicationProblems(ok, lot({ expired: true }))).toEqual(['lot_expired']);
    expect(applicationProblems(ok, lot({ status: 'quarantined' as StockLot['status'] }))).toEqual(['lot_unavailable']);
    expect(applicationProblems(ok, lot({ remaining: { value: 0, unit: 'ml' } }))).toEqual(['lot_unavailable', 'insufficient']);
    expect(applicationProblems({ ...ok, quantity: 7 }, lot())).toEqual(['insufficient']);
    expect(applicationProblems({ ...ok, unit: 'U' }, lot())).toEqual(['unit_mismatch']);
    expect(applicationProblems({ ...ok, quantity: 0 }, lot())).toEqual(['quantity_required']);
    const anesthetic = { ...newApplication('a2', 'anesthetic'), regionId: 'lips', quantity: 1 };
    expect(applicationProblems(anesthetic, undefined)).toEqual([]);
  });

  it('sends the iPhone app’s application shape, trimmed', () => {
    const d = { ...withLot(newApplication('a1'), lot()), regionId: 'lips', side: 'bilateral' as const, quantity: 0.1, depth: ' submucosa ', technique: ' ' };
    expect(applicationPayload(d)).toEqual({
      id: 'a1',
      productKind: 'filler',
      productName: 'Ácido hialurônico Lábios 1 ml',
      region: { id: 'lips', side: 'bilateral' },
      quantity: { value: 0.1, unit: 'ml' },
      lot: { code: 'JV-88231', productId: 'prod-filler' },
      depth: 'submucosa',
    });
    expect(applicationPayload(newApplication('a2', 'anesthetic'))).toMatchObject({ lot: null, quantity: { value: 0, unit: 'ml' } });
    expect(applicationPayload({ ...newApplication('a3'), lotCode: 'X1' }).lot).toEqual({ code: 'X1' });
  });

  it('reads an application back into the editor', () => {
    const a = { id: 'r1', productKind: 'toxin', productName: null, lotId: 'lot-9', lotCode: 'C3456A', productId: null, regionId: 'glabella', side: 'midline', quantity: 20, unit: 'U', depth: null, technique: 'pontos' } as unknown as RecordApplication;
    expect(fromRecordApplication(a, [])).toMatchObject({ productName: '', lotId: 'lot-9', lotCode: 'C3456A', depth: '', technique: 'pontos' });
    expect(fromRecordApplication({ ...a, lotId: null }, [lot()]).lotId).toBeNull();
  });

  it('splits intercurrences one per line', () => {
    expect(intercurrenceLines(' edema leve \n\n hematoma ')).toEqual(['edema leve', 'hematoma']);
    expect(intercurrenceLines(Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n'))).toHaveLength(20);
    expect(intercurrenceLines('x'.repeat(600))[0]).toHaveLength(500);
  });

  it('knows when hyaluronidase must be at hand', () => {
    expect(involvesFiller(false, [newApplication('a', 'toxin')])).toBe(false);
    expect(involvesFiller(false, [newApplication('a', 'filler')])).toBe(true);
    expect(involvesFiller(true, [])).toBe(true);
  });
});

describe('record summaries', () => {
  const record = {
    applications: [
      { productKind: 'toxin', productName: 'Botox', lotCode: 'C3456A', unit: 'U', quantity: 10, regionId: 'glabella' },
      { productKind: 'toxin', productName: 'Botox', lotCode: 'C3456A', unit: 'U', quantity: 5.5, regionId: 'forehead' },
      { productKind: 'filler', productName: null, lotCode: null, unit: 'ml', quantity: 0.1, regionId: 'glabella' },
    ],
  } as unknown as ClinicalRecord;
  it('sums quantities per product, lot and unit and lists regions once', () => {
    expect(productLines(record)).toEqual([
      { productKind: 'toxin', productName: 'Botox', lotCode: 'C3456A', unit: 'U', quantity: 15.5 },
      { productKind: 'filler', productName: null, lotCode: null, unit: 'ml', quantity: 0.1 },
    ]);
    expect(recordRegions(record)).toEqual(['glabella', 'forehead']);
  });
});

describe('checklist template editing', () => {
  const item = (key: string, phase: EditableItem['phase'], position: number): EditableItem => ({ key, phase, label: null, required: false, position, builtin: true, uid: `${phase}:${key}` });

  it('derives unique keys from the text', () => {
    expect(templateItemKey('Teste de alergia', new Set())).toBe('custom_teste_de_alergia');
    expect(templateItemKey('Teste de alergia', new Set(['custom_teste_de_alergia']))).toBe('custom_teste_de_alergia_2');
    expect(templateItemKey('Teste de alergia', new Set(['custom_teste_de_alergia', 'custom_teste_de_alergia_2']))).toBe('custom_teste_de_alergia_3');
    expect(templateItemKey('!!!', new Set())).toBe('custom_item');
    expect(templateItemKey('Ação pós-procedimento', new Set())).toBe('custom_acao_pos_procedimento');
    const long = templateItemKey('a'.repeat(200), new Set());
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('adds a clinic item at the end, not required', () => {
    const items = addTemplateItem([item('consent_signed', 'before', 0)], 'after', ' Ligar no dia seguinte ');
    expect(items[1]).toMatchObject({ key: 'custom_ligar_no_dia_seguinte', phase: 'after', label: 'Ligar no dia seguinte', required: false, builtin: false, position: 1 });
  });

  it('moves an item within its own phase only', () => {
    const items = [item('a', 'before', 0), item('x', 'during', 1), item('b', 'before', 2), item('c', 'before', 3)];
    expect(moveTemplateItem(items, 'before:b', -1).map((i) => i.key)).toEqual(['b', 'x', 'a', 'c']);
    expect(moveTemplateItem(items, 'before:b', 1).map((i) => i.key)).toEqual(['a', 'x', 'c', 'b']);
    expect(moveTemplateItem(items, 'before:a', -1).map((i) => i.key)).toEqual(['a', 'x', 'b', 'c']);
    expect(moveTemplateItem(items, 'during:x', 1).map((i) => i.key)).toEqual(['a', 'x', 'b', 'c']);
    expect(moveTemplateItem(items, 'nope', 1)).toEqual(items);
    expect(moveTemplateItem(items, 'before:b', 1).map((i) => i.position)).toEqual([0, 1, 2, 3]);
  });
});

describe('sessions in the patient record', () => {
  it('summarises the record state per session: a draft anywhere still needs signing', () => {
    const states = recordStates([
      { sessionId: 's1', status: 'signed' },
      { sessionId: 's1', status: 'draft' },
      { sessionId: 's1', status: 'signed' },
      { sessionId: 's2', status: 'signed' },
      { sessionId: null, status: 'draft' },
    ]);
    expect(Object.fromEntries(states)).toEqual({ s1: 'draft', s2: 'signed' });
  });

});
