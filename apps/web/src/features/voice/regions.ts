/** The facial region ids shared with the server and the iPhone app (labels: `voice.region.<id>`). */
export const REGION_LIST = [
  'glabella', 'corrugator', 'procerus', 'forehead', 'crows_feet', 'brow_lift', 'bunny_lines', 'upper_lip', 'lower_lip', 'lips', 'philtrum', 'nasolabial',
  'marionette', 'malar', 'tear_trough', 'temple', 'chin', 'mentalis', 'jawline', 'masseter', 'nose', 'dao', 'neck', 'gummy_smile',
] as const;

export const REGION_IDS: ReadonlySet<string> = new Set(REGION_LIST);
