/**
 * The iPhone/iPad app's API contract (contracts.md §8 "iOS contract"): for every endpoint the app calls
 * (apps/ios/Packages/Networking/Sources/Networking/Endpoints/*.swift and the resumable upload protocol of
 * Upload/UploadService.swift), the route must exist with the right method, a request encoded exactly as the
 * Swift Codable models encode it must validate against our input schema, and our response schema must be
 * decodable by the Swift model (every non-optional Swift field always present and never null, enums only
 * with values the app knows, compatible JSON types).
 *
 * The Swift models are mirrored below as zod schemas (`swift.*`), field by field: `T?` → `.nullish()`,
 * `Date` → ISO 8601 string, `Int`/`Int64` → integer, `Double` → number, Swift enums → their raw values.
 *
 * Every endpoint of the app is served on this branch (Builds 1, 2 and 3B), so every one is checked here.
 */
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IOS_PROFILE_ROUTES, registry, type AnyAction } from '@af/core';
import { createTestApi, type TestApi } from './setup';

// ── Swift models (apps/ios/Packages/Core/Sources/Core/Models, Networking/Endpoints) ─────────────
const id = () => z.string();
const date = () => z.string();
const int = () => z.number().int();
const money = z.object({ amountCents: int(), currency: z.string() });
const jsonValue = z.unknown();

const productKind = z.enum(['toxin', 'filler', 'biostimulator', 'hyaluronidase', 'other']);
const quantityUnit = z.enum(['U', 'ml', 'vial']);
const consentPurpose = z.enum(['face_capture', 'explanation_video', 'media_sharing']);

export const swift = {
  TokenPair: z.object({
    accessToken: z.string(),
    accessTokenExpiresAt: date(),
    refreshToken: z.string(),
    refreshTokenExpiresAt: date(),
  }),
  TOTPEnrollment: z.object({ secret: z.string(), otpauthURI: z.string(), digits: int(), period: int() }),
  UserProfile: z.object({
    id: id(),
    displayName: z.string(),
    salutation: z.string().nullish(),
    email: z.string(),
    isFounder: z.boolean(),
  }),
  ClinicMembership: z.object({
    organizationId: id(),
    organizationName: z.string(),
    clinicId: id(),
    clinicName: z.string(),
    timeZone: z.string(),
    permissions: z.array(z.string()),
  }),
  ConsentRecord: z.object({
    purpose: consentPurpose,
    grantedAt: date(),
    revokedAt: date().nullish(),
    recordedBy: id().nullish(),
  }),
  UploadPartReceipt: z.object({ partNumber: int(), etag: z.string(), sha256: z.string() }),
  AIProposal: z.object({
    id: id(),
    actionId: z.string(),
    input: jsonValue,
    rationale: z.string(),
    summary: z.string(),
    effects: z.array(z.string()),
    cost: money.nullish(),
    status: z.enum(['pending', 'confirmed', 'rejected', 'executed', 'failed', 'expired']),
    createdAt: date(),
  }),
};
const SignInChallenge = z.object({
  status: z.enum(['second_factor_required', 'enrollment_required']),
  challengeId: z.string(),
  methods: z.array(z.enum(['totp', 'passkey', 'recovery_code'])),
  enrollment: swift.TOTPEnrollment.nullish(),
  expiresAt: date(),
});
const SignInResult = z.object({
  tokens: swift.TokenPair,
  user: swift.UserProfile,
  memberships: z.array(swift.ClinicMembership),
  recoveryCodes: z.array(z.string()).nullish(),
  remainingRecoveryCodes: int().nullish(),
});
const PasskeyAssertionOptions = z.object({
  challenge: z.string(),
  relyingPartyId: z.string(),
  allowCredentialIds: z.array(z.string()),
  timeoutMs: int(),
});
const MeResponse = z.object({ user: swift.UserProfile, memberships: z.array(swift.ClinicMembership) });
const PatientSummary = z.object({
  id: id(),
  displayName: z.string(),
  subjectRef: z.string(),
  consents: z.array(swift.ConsentRecord),
});
const SessionContext = z.object({
  id: id(),
  number: int(),
  patient: PatientSummary,
  clinicId: id(),
  professionalName: z.string().nullish(),
  startsAt: date(),
  procedureSummary: z.string().nullish(),
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullish() });
const UploadSession = z.object({ uploadId: id(), partSize: int(), partCount: int(), expiresAt: date() });
const UploadStatus = z.object({
  uploadId: id(),
  state: z.enum(['open', 'completed', 'expired']),
  receivedParts: z.array(swift.UploadPartReceipt),
});
const CompletedUpload = z.object({
  objectId: z.string(),
  kind: z.enum(['scan_package', 'explanation_video', 'incident_photo']),
  byteSize: int(),
});
const PatientPhoto = z.object({
  id: z.string(),
  sessionId: id().nullish(),
  takenAt: date(),
  angle: z.enum(['front', 'left_45', 'right_45']),
  url: z.string(),
  urlExpiresAt: date(),
});
const ClinicalApplication = z.object({
  id: z.string(),
  productKind,
  productName: z.string().nullish(),
  region: z.object({ id: z.string(), side: z.enum(['left', 'right', 'bilateral', 'midline']) }),
  quantity: z.object({ value: z.number(), unit: quantityUnit }),
  lot: z
    .object({
      code: z.string(),
      productId: id().nullish(),
      productName: z.string().nullish(),
      productKind: productKind.nullish(),
    })
    .nullish(),
  depth: z.string().nullish(),
  technique: z.string().nullish(),
});
const ClinicalRecordDraft = z.object({
  patientId: id().nullish(),
  sessionId: id().nullish(),
  transcript: z.string(),
  applications: z.array(ClinicalApplication),
  intercurrences: z.array(z.string()).nullish(),
  returnDate: date().nullish(),
  returnInDays: int().nullish(),
  notes: z.string().nullish(),
  unparsedFragments: z.array(z.string()),
  warnings: z.array(
    z.object({
      code: z.enum([
        'lot_missing',
        'lot_not_in_stock',
        'lot_expired',
        'quantity_missing',
        'region_unknown',
        'product_unknown',
        'return_date_missing',
      ]),
      applicationId: z.string().nullish(),
      detail: z.string().nullish(),
    }),
  ),
});
const ProposalResult = z.object({ proposal: swift.AIProposal, result: jsonValue.nullish() });
const EmergencyProtocol = z.object({
  id: id(),
  title: z.string(),
  version: z.string(),
  approvedBy: z.string().nullish(),
  updatedAt: date(),
  steps: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['action', 'assessment', 'protocol_review', 'stock_check', 'referral_call']),
      title: z.string(),
      detail: z.string().nullish(),
      instructions: z.array(z.string()),
    }),
  ),
});
const ReferralContact = z.object({
  id: id(),
  name: z.string(),
  role: z.string(),
  phone: z.string(),
  isPrimary: z.boolean(),
});
const IncidentHeader = z.object({
  id: id(),
  sessionId: id().nullish(),
  patientId: id().nullish(),
  protocolId: id(),
  protocolVersion: z.string(),
  startedAt: date(),
  context: z.string().nullish(),
});
const AcceptedEvents = z.object({ accepted: z.array(z.string()) });
const StockLot = z.object({
  id: id(),
  code: z.string(),
  productId: id(),
  productName: z.string(),
  productKind,
  remaining: z.object({ value: z.number(), unit: quantityUnit }),
  packages: int(),
  location: z.string().nullish(),
  expiresAt: date(),
});
const ScanProcessingJob = z.object({
  jobId: z.string(),
  scanId: z.string(),
  state: z.enum(['queued', 'processing', 'done', 'failed']),
  estimatedCost: money.nullish(),
});
const PlannedPoint = z.object({
  id: id(),
  label: z.string(),
  regionId: z.string(),
  productKind,
  productName: z.string().nullish(),
  quantity: z.object({ value: z.number(), unit: quantityUnit }),
  depth: z.string().nullish(),
  technique: z.string().nullish(),
  sites: z.array(z.array(z.number())),
  targetMuscleId: z.string().nullish(),
  plannedBy: z.string().nullish(),
});
const anatomyLayerId = z.enum([
  'skin',
  'fat',
  'smas_ligaments',
  'muscles',
  'arteries',
  'veins',
  'nerves',
  'bone',
  'risk_zones',
  'planned_points',
]);
const LayerPackInfo = z.object({
  layerId: anatomyLayerId,
  status: z.enum(['installed', 'not_installed', 'downloading']),
  version: z.string().nullish(),
  downloadURL: z.string().nullish(),
  sha256: z.string().nullish(),
  byteSize: int().nullish(),
  licence: z.string().nullish(),
});
const CopilotBlock = z.object({ type: z.enum(['stock_check', 'metrics', 'list']), title: z.string() });
const CopilotReply = z.object({
  conversationId: id(),
  messageId: z.string(),
  text: z.string().nullish(),
  blocks: z.array(CopilotBlock),
  proposals: z.array(swift.AIProposal),
  suggestions: z.array(z.string()),
  cost: money.nullish(),
});

// ── Requests exactly as the app encodes them (JSONCoding: ISO 8601 with whole seconds; nil keys omitted) ──
const U = {
  org: '01936f2e-0000-7000-8000-000000000001',
  clinic: '01936f2e-0000-7000-8000-000000000002',
  patient: '01936f2e-0000-7000-8000-000000000003',
  session: '01936f2e-0000-7000-8000-000000000004',
  upload: '01936f2e-0000-7000-8000-000000000005',
  proposal: '01936f2e-0000-7000-8000-000000000006',
  protocol: '01936f2e-0000-7000-8000-000000000007',
  incident: '01936f2e-0000-7000-8000-000000000008',
  event: '01936f2e-0000-7000-8000-000000000009',
  user: '01936f2e-0000-7000-8000-00000000000a',
  conversation: '01936f2e-0000-7000-8000-00000000000b',
  scan: '01936f2e-0000-7000-8000-00000000000c',
  media: '01936f2e-0000-7000-8000-00000000000d',
  application: '6F9619FF-8B86-4D11-B42D-00C04FC964FF',
};
const SHA = 'a'.repeat(64);
const AT = '2026-11-29T18:02:11Z';

interface Contract {
  /** Endpoint struct in the Swift sources. */
  readonly swift: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path template below /v1, as the app builds it. */
  readonly path: string;
  /** Path parameters, query items and body as the app sends them (merged as the API merges them). */
  readonly params?: Record<string, string>;
  readonly query?: Record<string, string>;
  readonly body?: Record<string, unknown>;
  /** The Swift response model (null: EmptyResponse). */
  readonly response: z.ZodType | null;
}

const CONTRACTS: Contract[] = [
  // Auth (AuthEndpoints.swift)
  {
    swift: 'API.Auth.SignIn',
    method: 'POST',
    path: '/auth/sign-in',
    body: { email: 'marina@aurora.local', password: 'secret password 42', deviceName: 'iPhone de Marina' },
    response: SignInChallenge,
  },
  {
    swift: 'API.Auth.VerifyTOTP',
    method: 'POST',
    path: '/auth/2fa/totp/verify',
    body: { challengeId: 'ch_1', code: '123456' },
    response: SignInResult,
  },
  {
    swift: 'API.Auth.ConfirmTOTPEnrollment',
    method: 'POST',
    path: '/auth/2fa/totp/enroll',
    body: { challengeId: 'ch_1', code: '123456' },
    response: SignInResult,
  },
  {
    swift: 'API.Auth.VerifyRecoveryCode',
    method: 'POST',
    path: '/auth/2fa/recovery-code/verify',
    body: { challengeId: 'ch_1', code: 'ABCD-EFGH' },
    response: SignInResult,
  },
  {
    swift: 'API.Auth.PasskeyOptions',
    method: 'POST',
    path: '/auth/2fa/passkey/options',
    body: { challengeId: 'ch_1' },
    response: PasskeyAssertionOptions,
  },
  {
    swift: 'API.Auth.PasskeyVerify',
    method: 'POST',
    path: '/auth/2fa/passkey/verify',
    body: {
      challengeId: 'ch_1',
      assertion: {
        credentialId: 'cred',
        clientDataJSON: 'e30',
        authenticatorData: 'AA',
        signature: 'AA',
        userHandle: 'dXNlcg',
      },
    },
    response: SignInResult,
  },
  {
    swift: 'API.Auth.Refresh',
    method: 'POST',
    path: '/auth/token/refresh',
    body: { refreshToken: 'rt_9Hc2kQ7sLx0P4nV8bW1mZt5Ry3Ue6Ao2Ji' },
    response: swift.TokenPair,
  },
  {
    swift: 'API.Auth.SignOut',
    method: 'POST',
    path: '/auth/sign-out',
    body: { refreshToken: 'rt_9Hc2kQ7sLx0P4nV8bW1mZt5Ry3Ue6Ao2Ji' },
    response: null,
  },
  { swift: 'API.Auth.Me', method: 'GET', path: '/me', response: MeResponse },
  // Clinical (ClinicalEndpoints.swift)
  {
    swift: 'API.Agenda.Sessions',
    method: 'GET',
    path: '/clinics/{clinicId}/sessions',
    params: { clinicId: U.clinic },
    query: { date: '2026-11-30', limit: '50' },
    response: page(SessionContext),
  },
  {
    swift: 'API.Agenda.Session',
    method: 'GET',
    path: '/sessions/{sessionId}',
    params: { sessionId: U.session },
    response: SessionContext,
  },
  {
    swift: 'API.Consents.Record',
    method: 'POST',
    path: '/patients/{patientId}/consents',
    params: { patientId: U.patient },
    body: { purpose: 'face_capture', textVersion: '2026-11' },
    response: swift.ConsentRecord,
  },
  {
    swift: 'API.Uploads.Create',
    method: 'POST',
    path: '/uploads',
    body: {
      kind: 'incident_photo',
      patientId: U.patient,
      contentType: 'image/jpeg',
      byteSize: 2_048_000,
      sha256: SHA,
      metadata: { angle: 'front' },
    },
    response: UploadSession,
  },
  {
    swift: 'API.Uploads.Status',
    method: 'GET',
    path: '/uploads/{uploadId}',
    params: { uploadId: U.upload },
    response: UploadStatus,
  },
  // UploadService: each part is PUT as application/octet-stream with X-Content-SHA256 (no JSON body).
  {
    swift: 'APIClient.uploadPart (UploadService)',
    method: 'PUT',
    path: '/uploads/{uploadId}/parts/{partNumber}',
    params: { uploadId: U.upload, partNumber: '1' },
    body: { sha256: SHA },
    response: swift.UploadPartReceipt,
  },
  {
    swift: 'API.Uploads.Complete',
    method: 'POST',
    path: '/uploads/{uploadId}/complete',
    params: { uploadId: U.upload },
    body: { parts: [{ partNumber: 1, etag: '"abc"', sha256: SHA }] },
    response: CompletedUpload,
  },
  // Build 5B: UploadService waits for the server's check of the file before it reports the upload done.
  {
    swift: 'UploadService (API.Uploads.FileCheck)',
    method: 'GET',
    path: '/uploads/{uploadId}/file',
    params: { uploadId: U.upload },
    response: z.object({
      uploadId: id(),
      objectId: z.string(),
      kind: z.string(),
      status: z.enum(['processing', 'available', 'quarantined', 'rejected']),
      reason: z.string().nullish(),
    }),
  },
  {
    swift: 'API.Mirror.StandardPhotos',
    method: 'GET',
    path: '/patients/{patientId}/photos',
    params: { patientId: U.patient },
    query: { kind: 'standardized', limit: '30' },
    response: page(PatientPhoto),
  },
  {
    swift: 'API.Records.Structure',
    method: 'POST',
    path: '/records/drafts/structure',
    body: {
      sessionId: U.session,
      transcript: 'Aplicado toxina A, quatro unidades na glabela, lote TX-88A1.',
      locale: 'pt-BR',
    },
    response: ClinicalRecordDraft,
  },
  {
    swift: 'API.Proposals.Create',
    method: 'POST',
    path: '/ai/proposals',
    body: {
      actionId: 'records.create',
      input: {
        sessionId: U.session,
        transcript: 'x',
        applications: [
          {
            id: U.application,
            productKind: 'toxin',
            region: { id: 'glabella', side: 'midline' },
            quantity: { value: 4, unit: 'U' },
            lot: { code: 'TX-88A1' },
          },
        ],
        intercurrences: [],
        returnInDays: 14,
        unparsedFragments: [],
        warnings: [],
      },
      rationale: 'voice_clinic.dictation',
    },
    response: swift.AIProposal,
  },
  {
    swift: 'API.Proposals.Confirm',
    method: 'POST',
    path: '/ai/proposals/{proposalId}/confirm',
    params: { proposalId: U.proposal },
    response: ProposalResult,
  },
  {
    swift: 'API.Proposals.Reject',
    method: 'POST',
    path: '/ai/proposals/{proposalId}/reject',
    params: { proposalId: U.proposal },
    body: { reason: 'edited' },
    response: swift.AIProposal,
  },
  // Emergency, stock and Copilot (EmergencyCopilotEndpoints.swift)
  {
    swift: 'API.Emergency.Protocols',
    method: 'GET',
    path: '/clinics/{clinicId}/emergency-protocols',
    params: { clinicId: U.clinic },
    response: z.array(EmergencyProtocol),
  },
  {
    swift: 'API.Emergency.ReferralContacts',
    method: 'GET',
    path: '/clinics/{clinicId}/referral-contacts',
    params: { clinicId: U.clinic },
    response: z.array(ReferralContact),
  },
  {
    swift: 'API.Emergency.OpenIncident',
    method: 'PUT',
    path: '/incidents/{incidentId}',
    params: { incidentId: U.incident },
    body: {
      id: U.incident,
      patientId: U.patient,
      protocolId: U.protocol,
      protocolVersion: '3',
      startedAt: AT,
      context: 'lábio superior · AH 0,4 ml',
    },
    response: IncidentHeader,
  },
  {
    swift: 'API.Emergency.AppendEvents',
    method: 'POST',
    path: '/incidents/{incidentId}/events',
    params: { incidentId: U.incident },
    body: {
      events: [
        {
          id: U.event,
          incidentId: U.incident,
          kind: 'step_completed',
          stepId: 'stop',
          occurredAt: AT,
          elapsedSeconds: 12.5,
          recordedBy: U.user,
        },
      ],
    },
    response: AcceptedEvents,
  },
  {
    swift: 'API.Stock.Lots',
    method: 'GET',
    path: '/clinics/{clinicId}/stock/lots',
    params: { clinicId: U.clinic },
    query: { limit: '100', inStock: 'true', productKind: 'hyaluronidase' },
    response: page(StockLot),
  },
  // 3D scans, Smart Face Map and AR layer packs (ClinicalEndpoints.swift; served by Build 3B)
  {
    swift: 'API.Scans.Process',
    method: 'POST',
    path: '/scans/{scanId}/process',
    params: { scanId: U.scan },
    response: ScanProcessingJob,
  },
  {
    swift: 'API.Mirror.PlannedPoints',
    method: 'GET',
    path: '/sessions/{sessionId}/planned-points',
    params: { sessionId: U.session },
    response: z.array(PlannedPoint),
  },
  {
    swift: 'API.Mirror.LayerPacks',
    method: 'GET',
    path: '/anatomy/layer-packs',
    query: { platform: 'ios_arkit_face' },
    response: z.array(LayerPackInfo),
  },
  // Patient media send (ClinicalEndpoints.swift; served by Build 2 messaging). The app decodes EmptyResponse.
  {
    swift: 'API.Mirror.SendToPatient',
    method: 'POST',
    path: '/patients/{patientId}/media/send',
    params: { patientId: U.patient },
    body: { mediaId: U.media, note: 'Seu vídeo explicativo' },
    response: null,
  },
  {
    swift: 'API.Copilot.Ask',
    method: 'POST',
    path: '/copilot/messages',
    body: { message: 'Tenho estoque para amanhã?', inputMode: 'voice', locale: 'pt-BR' },
    response: CopilotReply,
  },
];

/**
 * Contract gaps found by this test in endpoints whose code belongs to other parts of the codebase (each
 * with the exact mismatch). They are asserted to STILL be gaps: the day one is fixed, this test fails so
 * the entry is removed and the endpoint is checked in full. They are reported to the lead; none is
 * counted as passing.
 */
const KNOWN_GAPS: Record<string, string> = {};

// ── Structural check: can the Swift model decode what our output schema allows? ─────────────
type Json = Record<string, unknown>;

function variants(s: Json): { types: Json[]; nullable: boolean } {
  const many = (s.anyOf ?? s.oneOf) as Json[] | undefined;
  if (many) {
    const types: Json[] = [];
    let nullable = false;
    for (const v of many) {
      const inner = variants(v);
      nullable ||= inner.nullable;
      types.push(...inner.types);
    }
    return { types, nullable };
  }
  if (Array.isArray(s.type)) {
    const ts = s.type as string[];
    return {
      types: ts.filter((t) => t !== 'null').map((t) => ({ ...s, type: t })),
      nullable: ts.includes('null'),
    };
  }
  if (s.type === 'null') return { types: [], nullable: true };
  return { types: [s], nullable: false };
}

function compat(sw: Json, ours: Json, path: string, swiftOptional: boolean, errors: string[]): void {
  const swv = variants(sw);
  const ov = variants(ours);
  const s = swv.types[0];
  // JSONValue (`{}`): anything decodes, null included.
  if (!s || s.type === undefined) return;
  if (ov.nullable && !swv.nullable && !swiftOptional)
    errors.push(`${path}: may be null, the app requires a value`);
  for (const o of ov.types) {
    if (Object.keys(o).length === 0) {
      errors.push(`${path}: untyped in our schema, the app expects ${JSON.stringify(s.type)}`);
      continue;
    }
    switch (s.type) {
      case 'object': {
        if (o.type !== 'object') {
          errors.push(`${path}: is ${String(o.type)}, the app expects an object`);
          break;
        }
        const sp = (s.properties ?? {}) as Record<string, Json>;
        const op = (o.properties ?? {}) as Record<string, Json>;
        const sreq = new Set((s.required ?? []) as string[]);
        const oreq = new Set((o.required ?? []) as string[]);
        for (const [k, child] of Object.entries(sp)) {
          const optional = !sreq.has(k);
          if (!(k in op)) {
            if (!optional) errors.push(`${path}.${k}: missing (the app requires it)`);
            continue;
          }
          if (!optional && !oreq.has(k))
            errors.push(`${path}.${k}: optional in our schema, the app requires it`);
          compat(child, op[k]!, `${path}.${k}`, optional, errors);
        }
        break;
      }
      case 'array':
        if (o.type !== 'array') errors.push(`${path}: is ${String(o.type)}, the app expects an array`);
        else compat((s.items ?? {}) as Json, (o.items ?? {}) as Json, `${path}[]`, false, errors);
        break;
      case 'string': {
        if (o.type !== 'string') {
          errors.push(`${path}: is ${String(o.type)}, the app expects a string`);
          break;
        }
        const allowed = s.enum as string[] | undefined;
        const ours =
          (o.enum as string[] | undefined) ?? (o.const !== undefined ? [o.const as string] : undefined);
        if (allowed && ours) {
          const unknown = ours.filter((v) => !allowed.includes(v));
          if (unknown.length) errors.push(`${path}: values the app cannot decode: ${unknown.join(', ')}`);
        }
        break;
      }
      case 'integer':
        if (o.type !== 'integer') errors.push(`${path}: is ${String(o.type)}, the app expects an integer`);
        break;
      case 'number':
        if (o.type !== 'number' && o.type !== 'integer')
          errors.push(`${path}: is ${String(o.type)}, the app expects a number`);
        break;
      case 'boolean':
        if (o.type !== 'boolean') errors.push(`${path}: is ${String(o.type)}, the app expects a boolean`);
        break;
      default:
        break;
    }
  }
}

const toJson = (schema: z.ZodType, io: 'input' | 'output') =>
  z.toJSONSchema(schema, { io, unrepresentable: 'any', reused: 'inline' }) as Json;

export function contractErrors(action: AnyAction, c: Contract): string[] {
  const errors: string[] = [];
  const input = { ...(c.query ?? {}), ...(c.body ?? {}), ...(c.params ?? {}) };
  const parsed = action.input.safeParse(input);
  if (!parsed.success)
    errors.push(...parsed.error.issues.map((i) => `request ${i.path.join('.') || '(root)'}: ${i.message}`));
  if (c.response)
    compat(toJson(c.response, 'input'), toJson(action.output, 'output'), 'response', false, errors);
  return errors;
}

// Build 5B: where the app's shape differs from the web's, the app (X-Client: ios/…) is served by a profile action.
const actionFor = (method: string, path: string) => {
  const profile = IOS_PROFILE_ROUTES.find((r) => r.method === method && r.contractPath === path);
  return profile
    ? registry.get(profile.profileId)
    : registry.all().find((a) => a.method === method && a.path === path);
};
const fastifyUrl = (path: string) => `/v1${path.replace(/\{(\w+)\}/g, ':$1')}`;

let api: TestApi;
beforeAll(async () => {
  api = await createTestApi('ioscontract');
}, 120_000);
afterAll(() => api.close());

describe('iOS contract: every endpoint the app calls', () => {
  it('the list covers every endpoint struct in the Swift sources', () => {
    const swiftStructs = CONTRACTS.map((c) => c.swift).filter((s) => s.startsWith('API.'));
    // 30 endpoint structs in AuthEndpoints.swift, ClinicalEndpoints.swift and EmergencyCopilotEndpoints.swift.
    expect(new Set(swiftStructs).size).toBe(30);
  });

  for (const c of CONTRACTS) {
    const gap = KNOWN_GAPS[c.swift];
    it(`${c.method} ${c.path} (${c.swift})${gap ? ' — known gap' : ''}`, () => {
      const exists = api.app.hasRoute({ method: c.method, url: fastifyUrl(c.path) });
      const action = actionFor(c.method, c.path);
      const errors =
        !exists || !action ? [`route ${c.method} /v1${c.path} does not exist`] : contractErrors(action, c);
      if (gap) {
        // Still a gap (reported to the lead). When it is fixed, remove it from KNOWN_GAPS.
        expect(errors.length, `${c.swift} now meets the contract: remove it from KNOWN_GAPS`).toBeGreaterThan(
          0,
        );
      } else {
        expect(errors).toEqual([]);
      }
    });
  }
});

describe('the checker itself', () => {
  const action = (output: z.ZodType) => ({ input: z.object({}), output }) as unknown as AnyAction;
  const c = (response: z.ZodType): Contract => ({ swift: 'x', method: 'GET', path: '/x', response });
  it('catches missing, nullable, optional, enum and type mismatches', () => {
    const app = z.object({
      a: z.string(),
      b: z.enum(['x', 'y']),
      c: z.number().int(),
      d: z.string().nullish(),
      e: z.array(z.object({ f: z.boolean() })),
    });
    expect(
      contractErrors(
        action(
          z.object({
            a: z.string(),
            b: z.enum(['x']),
            c: z.number().int(),
            e: z.array(z.object({ f: z.boolean() })),
            extra: z.string(),
          }),
        ),
        c(app),
      ),
    ).toEqual([]);
    expect(
      contractErrors(
        action(
          z.object({
            b: z.enum(['x', 'z']),
            c: z.number(),
            d: z.number(),
            e: z.array(z.object({ f: z.boolean().nullable() })),
          }),
        ),
        c(app),
      ),
    ).toEqual([
      'response.a: missing (the app requires it)',
      'response.b: values the app cannot decode: z',
      'response.c: is number, the app expects an integer',
      'response.d: is number, the app expects a string',
      'response.e[].f: may be null, the app requires a value',
    ]);
    expect(
      contractErrors(
        action(
          z.object({
            a: z.string().optional(),
            b: z.enum(['x']),
            c: z.number().int(),
            e: z.array(z.object({ f: z.boolean() })),
          }),
        ),
        c(app),
      ),
    ).toEqual(['response.a: optional in our schema, the app requires it']);
  });
});
