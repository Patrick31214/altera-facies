import { L, registerMessages, type LocalizedText } from '../../i18n/index';

/**
 * The facial region vocabulary shared with the iPhone app (Core/Models/Clinical.swift `RegionVocabulary`):
 * stable ids, whether a side applies, and the chip label. Structuring may only use these ids; anything
 * else becomes a `region_unknown` warning for the professional to fix.
 */
export interface RegionEntry {
  readonly id: string;
  readonly lateralised: boolean;
  readonly defaultSide: 'left' | 'right' | 'bilateral' | 'midline';
  readonly label: LocalizedText;
}

export const REGIONS: readonly RegionEntry[] = [
  { id: 'glabella', lateralised: false, defaultSide: 'midline', label: L('glabela', 'glabella', 'glabela') },
  { id: 'corrugator', lateralised: true, defaultSide: 'bilateral', label: L('corrugador', 'corrugator', 'corrugador') },
  { id: 'procerus', lateralised: false, defaultSide: 'midline', label: L('prócero', 'procerus', 'prócer') },
  { id: 'forehead', lateralised: false, defaultSide: 'midline', label: L('testa', 'forehead', 'frente') },
  { id: 'crows_feet', lateralised: true, defaultSide: 'bilateral', label: L('pés de galinha', 'crow’s feet', 'patas de gallo') },
  { id: 'brow_lift', lateralised: true, defaultSide: 'bilateral', label: L('cauda da sobrancelha', 'brow tail', 'cola de la ceja') },
  { id: 'bunny_lines', lateralised: true, defaultSide: 'bilateral', label: L('bunny lines', 'bunny lines', 'bunny lines') },
  { id: 'upper_lip', lateralised: false, defaultSide: 'midline', label: L('lábio superior', 'upper lip', 'labio superior') },
  { id: 'lower_lip', lateralised: false, defaultSide: 'midline', label: L('lábio inferior', 'lower lip', 'labio inferior') },
  { id: 'lips', lateralised: false, defaultSide: 'midline', label: L('lábios', 'lips', 'labios') },
  { id: 'philtrum', lateralised: false, defaultSide: 'midline', label: L('filtro', 'philtrum', 'filtrum') },
  { id: 'nasolabial', lateralised: true, defaultSide: 'bilateral', label: L('sulco nasogeniano', 'nasolabial fold', 'surco nasogeniano') },
  { id: 'marionette', lateralised: true, defaultSide: 'bilateral', label: L('linhas de marionete', 'marionette lines', 'líneas de marioneta') },
  { id: 'malar', lateralised: true, defaultSide: 'bilateral', label: L('malar', 'cheekbone', 'malar') },
  { id: 'tear_trough', lateralised: true, defaultSide: 'bilateral', label: L('olheira', 'tear trough', 'ojera') },
  { id: 'temple', lateralised: true, defaultSide: 'bilateral', label: L('têmpora', 'temple', 'sien') },
  { id: 'chin', lateralised: false, defaultSide: 'midline', label: L('mento', 'chin', 'mentón') },
  { id: 'mentalis', lateralised: false, defaultSide: 'midline', label: L('mentual', 'mentalis', 'mentoniano') },
  { id: 'jawline', lateralised: true, defaultSide: 'bilateral', label: L('mandíbula', 'jawline', 'mandíbula') },
  { id: 'masseter', lateralised: true, defaultSide: 'bilateral', label: L('masseter', 'masseter', 'masetero') },
  { id: 'nose', lateralised: false, defaultSide: 'midline', label: L('nariz', 'nose', 'nariz') },
  { id: 'dao', lateralised: true, defaultSide: 'bilateral', label: L('depressor do ângulo da boca', 'depressor anguli oris', 'depresor del ángulo de la boca') },
  { id: 'neck', lateralised: false, defaultSide: 'midline', label: L('pescoço', 'neck', 'cuello') },
  { id: 'gummy_smile', lateralised: false, defaultSide: 'midline', label: L('sorriso gengival', 'gummy smile', 'sonrisa gingival') },
];

export const REGION_IDS = new Set(REGIONS.map((r) => r.id));

registerMessages(Object.fromEntries(REGIONS.map((r) => [`voice.region.${r.id}`, r.label])));
