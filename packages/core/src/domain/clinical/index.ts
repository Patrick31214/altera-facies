import { catalogActions } from './catalog';
import { patientActions } from './patients';
import { photoActions } from './photos';
import { planActions } from './plans';
import { recordActions } from './records';
import { sessionActions } from './sessions';
import { stockActions } from './stock';

/** Hand-off "clinical": patients, sessions, products and lots, records, photos, Beauty Plan drafts. */
export const clinicalActions = [...patientActions, ...catalogActions, ...stockActions, ...sessionActions, ...recordActions, ...photoActions, ...planActions];

export { hasConsent, defineConsentPurpose, consentPurposes, patientDisplayName, patientDetail } from './patients';
export { onRecordCreated, recordView, zRecordDraft, type RecordDraft } from './records';
export { consumeLot, fefoLot, findLotByCode, expiryInstant, localDate, clinicTimeZone, STOCK_TOPIC } from './stock';
export { sessionViews, createSessionRow, dayBounds, AGENDA_TOPIC } from './sessions';
export { planView } from './plans';
export { STANDARD_SEQUENCE } from './photos';
export { patientDocumentTypes, normalizeDocument, normalizeContact } from './identity';
export { fold, normalizeLotCode, sealJson, openJson, sealText, openText } from './crypto';
export { ownScope as clinicalOwnScope, unitScope, wide, canOn, requireOn, loadPatient, assertPatientAccess } from './shared';
