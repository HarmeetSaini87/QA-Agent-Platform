/**
 * operationalEnvelopeValidator.ts — Operational Platform (Bucket A, WP-O1)
 *
 * The "reject bad datasets" gate. Pure, no side effects, no throw — validation is
 * DATA so dataset acceptance is objective (PR-4 success criterion: "0 schema
 * violations"). Must exist BEFORE the first W0 Track 3 recording so early
 * production data is validated from day one.
 *
 * Enforces the FROZEN PR-3 envelope contract, with the Operational Correlation
 * Law as the one inviolable rule: no event without a `locatorId`.
 */
import {
  OPERATIONAL_ENVELOPE_VERSION,
  UUID_V7_RE,
  type OperationalEnvelope,
  type OperationalProducer,
} from './types/operationalEnvelope';

export interface EnvelopeValidationResult {
  valid:  boolean;
  errors: string[];   // empty iff valid
}

const PRODUCERS: readonly OperationalProducer[] = ['healing', 'resolver', 'widget'];

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}
function isStringOrNull(v: unknown): v is string | null {
  return v === null || typeof v === 'string';
}

/**
 * Validate a single operational envelope against the frozen PR-3 contract.
 * Never throws. Accumulates ALL violations (not fail-fast) so a dataset scan can
 * report every problem at once.
 */
export function validateOperationalEnvelope(e: unknown): EnvelopeValidationResult {
  const errors: string[] = [];
  const push = (m: string) => errors.push(m);

  if (e === null || typeof e !== 'object') {
    return { valid: false, errors: ['envelope is not an object'] };
  }
  const env = e as Partial<OperationalEnvelope>;

  // Envelope identity
  if (env.envelopeVersion !== OPERATIONAL_ENVELOPE_VERSION) {
    push(`envelopeVersion must be ${OPERATIONAL_ENVELOPE_VERSION} (got ${String(env.envelopeVersion)})`);
  }
  if (typeof env.eventId !== 'string' || !UUID_V7_RE.test(env.eventId)) {
    push('eventId must be a valid UUID v7');
  }
  if (typeof env.producer !== 'string' || !PRODUCERS.includes(env.producer as OperationalProducer)) {
    push(`producer must be one of ${PRODUCERS.join('|')} (got ${String(env.producer)})`);
  }
  if (typeof env.producerVersion !== 'number' || !Number.isFinite(env.producerVersion)) {
    push('producerVersion must be a finite number');
  }

  // Operational Correlation Law — the one inviolable rule
  if (typeof env.locatorId !== 'string' || env.locatorId.trim() === '') {
    push('locatorId is required and must be a non-empty string (Operational Correlation Law)');
  }

  // Correlation scope fields — string | null
  if (!isStringOrNull(env.operationId)) push('operationId must be string or null');
  if (!isStringOrNull(env.stepId))      push('stepId must be string or null');
  if (!isStringOrNull(env.pageKey))     push('pageKey must be string or null');

  // Canonical timestamps
  if (!isFinitePositive(env.occurredAt))  push('occurredAt must be a positive epoch-ms number');
  if (!isFinitePositive(env.persistedAt)) push('persistedAt must be a positive epoch-ms number');
  if (isFinitePositive(env.occurredAt) && isFinitePositive(env.persistedAt) &&
      (env.persistedAt as number) < (env.occurredAt as number)) {
    push('persistedAt must be >= occurredAt (persistence cannot precede occurrence)');
  }

  // Payload presence (producer-specific validation is a later WP)
  if (env.payload === undefined || env.payload === null) push('payload is required');

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a dataset (array of envelopes). Returns per-record results + a summary.
 * "Dataset accepted" (PR-4) = zero invalid records.
 */
export function validateOperationalDataset(records: unknown[]): {
  accepted:      boolean;
  total:         number;
  invalidCount:  number;
  invalid:       Array<{ index: number; errors: string[] }>;
} {
  const invalid: Array<{ index: number; errors: string[] }> = [];
  records.forEach((r, index) => {
    const res = validateOperationalEnvelope(r);
    if (!res.valid) invalid.push({ index, errors: res.errors });
  });
  return {
    accepted:     invalid.length === 0,
    total:        records.length,
    invalidCount: invalid.length,
    invalid,
  };
}
