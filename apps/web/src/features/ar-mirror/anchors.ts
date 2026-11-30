import { type MuscleGroupId } from './muscles';

/**
 * MediaPipe landmark where each muscle's callout attaches (subject's own sides; +x of the canonical face is the
 * subject's left). Chosen on the canonical face model as the landmark nearest to the muscle belly's surface
 * projection, matching the iOS anchors (MuscleCatalog.swift) region by region:
 *
 * | Muscle                        | Left | Right | Central | Where                                   |
 * |-------------------------------|------|-------|---------|-----------------------------------------|
 * | corrugator                    | 285  | 55    |         | head of the eyebrow, lower edge         |
 * | procerus                      |      |       | 168     | nasion, between the brows               |
 * | frontalis                     |      |       | 299     | mid-forehead, subject's left (as iOS)   |
 * | orbicularis_oculi             | 265  | 35    |         | lateral orbital rim (crow's feet)       |
 * | zygomaticus_major             | 411  | 187   |         | mid-cheek, toward the mouth corner      |
 * | zygomaticus_minor             | 266  | 36    |         | upper lip elevator area beside the nose |
 * | levator_labii_alaeque_nasi    | 437  | 217   |         | side of the nose                        |
 * | nasalis                       |      |       | 197     | nasal dorsum                            |
 * | risorius                      | 434  | 214   |         | lateral to the mouth corner             |
 * | orbicularis_oris              |      |       | 0       | upper lip (labrale superius)            |
 * | depressor_anguli_oris         | 424  | 204   |         | below the mouth corner                  |
 * | depressor_labii_inferioris    | 406  | 182   |         | below the lower lip                     |
 * | mentalis                      |      |       | 199     | chin prominence                         |
 * | masseter                      | 288  | 58    |         | over the mandibular ramus               |
 * | platysma                      |      |       | 379     | lower jaw border, subject's left (as iOS) |
 */
export const MUSCLE_ANCHORS: Readonly<Record<string, number>> = {
  'corrugator.left': 285,
  'corrugator.right': 55,
  procerus: 168,
  frontalis: 299,
  'orbicularis_oculi.left': 265,
  'orbicularis_oculi.right': 35,
  'zygomaticus_major.left': 411,
  'zygomaticus_major.right': 187,
  'zygomaticus_minor.left': 266,
  'zygomaticus_minor.right': 36,
  'levator_labii_alaeque_nasi.left': 437,
  'levator_labii_alaeque_nasi.right': 217,
  nasalis: 197,
  'risorius.left': 434,
  'risorius.right': 214,
  orbicularis_oris: 0,
  'depressor_anguli_oris.left': 424,
  'depressor_anguli_oris.right': 204,
  'depressor_labii_inferioris.left': 406,
  'depressor_labii_inferioris.right': 182,
  mentalis: 199,
  'masseter.left': 288,
  'masseter.right': 58,
  platysma: 379,
};

/**
 * The muscles that always carry a callout in the muscles layer (as in the mockup), plus any other muscle while it
 * is clearly active.
 */
export const DEFAULT_CALLOUT_GROUPS: readonly MuscleGroupId[] = [
  'corrugator',
  'procerus',
  'frontalis',
  'orbicularis_oculi',
  'zygomaticus_major',
  'masseter',
];
