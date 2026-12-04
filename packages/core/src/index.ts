export * from './errors';
export * from './config';
export * from './i18n/index';
export * from './validators/index';
export * from './money/index';
export * from './crypto/index';
export * from './permissions/index';
export * from './actions/index';
export * from './audit/index';
export * from './spend/index';
export * from './entitlements/index';
export * from './mail/mailer';
export * from './billing/provider';
export * from './auth/challenges';
export * from './auth/sessions';
export * from './auth/tokens';
export * from './auth/totp';
export * from './auth/users';
export { registry, buildRegistry } from './registry';
export { seedRoleTemplates } from './domain/team';
export { expireProposals } from './domain/ai';
export { isFlagEnabled } from './domain/flags';
export { netMrr } from './domain/founder-subscriptions';
export { regenerateRecoveryCodes } from './domain/auth';
export { actorFromToken } from './auth/actor';
export { bootstrapFounder, FounderBootstrapError } from './domain/founder-bootstrap';
export { syncPermissionCatalog, syncRoleTemplates } from './permissions/sync';
export { createPendingSession, upsertDevice, deviceNameFromUserAgent } from './auth/sessions';
export { resolveTenant } from './auth/tenant';
// Build 2 (platform layer)
export * from './platform/index';
// Build 2 agenda: the reminder dispatcher (worker) and patient replies (messaging module)
export { dispatchAppointmentReminders, applyPatientReply, sendAppointmentMessage, AGENDA_PERMISSIONS } from './domain/agenda/index';
// Build 2 · Voice Clinic and Emergency Assist: the worker's entry points
export * from './domain/voice/worker';
export * from './domain/emergency/worker';
// Build 2 · Smart Stock & Purchase: the stock watch (worker)
export * from './domain/purchasing/worker';
// Build 4 — countries, payments, growth and network
export * from './countries/index';
export * from './payments/catalog';
export * from './payments/types';
export * from './payments/router';
export { toDecimal, fromDecimal, ProviderHttpError, type FetchLike } from './payments/http';
export {
  receiveWebhook,
  processPaymentEvent,
  retryPaymentEvents,
  reconcileCharges,
  syncPaymentAccounts,
  sendPayout,
  onChargeStatus,
  onSubscriptionEvent,
  applyChargeSnapshot,
  refreshCharge,
  paymentsRouter,
  gatewayOf,
  accountContext,
  type ChargeChange,
} from './payments/service';
export { chargeOut, zCharge, openPatientCharge, cancelOpenCharge, type PatientChargeInput } from './domain/payments';
export * from './billing/hooks';
export { runDunning, dunningPolicyFor, markInvoicePaid, applySubscriptionEvent, chargedAmount } from './billing/charging';
export * from './network/notify';
// Binds Build 4's notifications to the platform's notifications (Build 2).
import './network/notify-platform';
export { dispatchNetworkOutbox, DISPATCH_JOB as NETWORK_NOTIFICATIONS_DISPATCH_JOB } from './network/outbox';
// Binds support's suggested replies to the platform AI engine (Build 2).
import './support/suggester-platform';
export { platformReplySuggester } from './support/suggester-platform';
export { bindWaitlistStats, zNetworkOverview, type NetworkOverview, type WaitlistStats } from './domain/founder-network-overview';
// Support attachments are files of the platform's object storage (Build 2).
export { SUPPORT_ATTACHMENT_KIND, SUPPORT_ATTACHMENT_MAX_BYTES, SUPPORT_ATTACHMENT_TYPES } from './support/files';
export { partnersMaintenance, sendPartnerPayout, registerPartnerHooks } from './partners/program';
export * from './support/index';
export { autoSuggestNewTickets } from './domain/support-platform';
export { scanQueues, remindDemos, openQueueItem } from './growth/queues';
export { rollupAnalytics } from './growth/analytics';
export { purgeUnconfirmed, confirmationMail, aadWaitlist } from './growth/waitlist';
export { loadGrowthSettings, defaultSiteContent } from './growth/content';
export { sendConfirmationReminders, purgeWaitlist, analyticsRollup } from './growth/jobs';
// Build 2 · messaging (WhatsApp, Secretary AI inbox) and Care AI follow-up
export * from './domain/messaging/public';
export * from './domain/care/public';
export * from './domain/marketing/public';
// Build 2 · the patient portal (sign-in, sessions, patient push)
export * from './domain/portal/public';
// Build 2 · documents and e-signature
export * from './domain/documents/public';
// Build 2 · Beauty Passport and LGPD self-service
export * from './domain/passport/public';
export * from './domain/lgpd/public';
export * from './domain/beautyplan/public';
// Build 3B · 3D faces
export * from './face3d/engine-client';
export * from './face3d/ports';
export { runReconstruction, failStalledReconstruction, RetryableRunError } from './face3d/runner';
export { runPackInstall } from './domain/face3d-platform';
export { verifyArPack, AR_UV_LAYOUTS } from './face3d/ar-pack';
export { ZipReader, ZipError, writeZip } from './face3d/zip';
export { PLATFORM_ENGINE_ORG } from './face3d/views';
export { syncFace3dEngine } from './face3d/sync';
export * from './face3d/analysis';
export { PlatformObjectStore, concatParts, FACE3D_PACK_KIND, FACE3D_RESULT_KIND } from './face3d/platform-store';
export { platformFace3dEvents, face3dEvents, setReconstructionLinkResolver, FACE3D_TOPIC, FACE3D_READY_CATEGORY } from './face3d/events';
export { runAnalysis } from './face3d/analysis-run';
// Build 5B · the iPhone/iPad app
export { IOS_PROFILE_ROUTES, iosActions, type IosProfileRoute } from './ios/actions';
export { validateAfscan, AFSCAN_MAX_BYTES, type AfscanSummary, type AfscanProblem } from './ios/afscan';
export { APNS_SCHEME, apnsConfig, apnsConfigFromEnv, apnsEndpoint, configureApns, parseApnsEndpoint, type ApnsConfig, type ApnsEnvironment } from './ios/push';
