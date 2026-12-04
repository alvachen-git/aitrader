import {
  contextFingerprint,
  contextIdentity,
  draftInputSchema,
  EMPTY_DRAFT,
  immutable,
  parsePreviewContext,
  PREVIEW_POLICY,
  validateDraft,
  type DraftInput,
  type DraftValidation,
  type PreviewContext,
} from './draft';

export type ValidationJob = Readonly<{
  generation: number;
  context: PreviewContext;
  input: DraftInput;
  startedAtMs: number;
}>;
export type DraftState = Readonly<{
  phase: 'draft' | 'validating' | 'invalid' | 'preview' | 'invalidated';
  input: DraftInput;
  context: PreviewContext;
  generation: number;
  observedAtMs: number;
  job: ValidationJob | null;
  result: DraftValidation | null;
  invalidation: string | null;
}>;
export function createDraftState(context: PreviewContext, now: number): DraftState {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('INVALID_CLOCK');
  return immutable({
    phase: 'draft',
    input: { ...EMPTY_DRAFT },
    context: parsePreviewContext(context),
    generation: 0,
    observedAtMs: now,
    job: null,
    result: null,
    invalidation: null,
  });
}
function invalidate(
  state: DraftState,
  reason: string,
  context: PreviewContext,
  now: number,
  clearInput = false,
): DraftState {
  return immutable({
    ...state,
    phase: 'invalidated',
    context,
    input: clearInput ? { ...EMPTY_DRAFT } : state.input,
    generation: state.generation + 1,
    observedAtMs: now,
    job: null,
    result: null,
    invalidation: reason,
  });
}
/** All data/context changes and time expiry revoke a preview; refresh never silently reapproves it. */
export function syncDraftState(
  state: DraftState,
  inputContext: PreviewContext,
  now: number,
): DraftState {
  let context: PreviewContext;
  try {
    context = parsePreviewContext(inputContext);
  } catch {
    return invalidate(state, 'INVALID_CONTEXT', state.context, state.observedAtMs);
  }
  if (!Number.isSafeInteger(now) || now < 0)
    return invalidate(state, 'INVALID_CLOCK', context, state.observedAtMs);
  if (now < state.observedAtMs) return invalidate(state, 'CLOCK_MOVED_BACKWARD', context, now);
  if (contextIdentity(context) !== contextIdentity(state.context))
    return invalidate(state, 'IDENTITY_CHANGED', context, now, true);
  if (contextFingerprint(context) !== contextFingerprint(state.context)) {
    if (state.phase === 'draft')
      return immutable({ ...state, context, generation: state.generation + 1, observedAtMs: now });
    return invalidate(state, 'CONTEXT_CHANGED', context, now);
  }
  if (state.phase === 'preview' && state.result?.preview && now >= state.result.preview.expiresAtMs)
    return invalidate(state, 'PREVIEW_EXPIRED', context, now);
  if (state.job && now - state.job.startedAtMs >= PREVIEW_POLICY.previewMaxAgeMs)
    return invalidate(state, 'VALIDATION_EXPIRED', context, now);
  return now === state.observedAtMs ? state : immutable({ ...state, observedAtMs: now });
}
export function editDraft(state: DraftState, patch: Partial<DraftInput>): DraftState {
  const input = draftInputSchema.parse({ ...state.input, ...patch });
  return immutable({
    ...state,
    input,
    phase: 'draft',
    generation: state.generation + 1,
    job: null,
    result: null,
    invalidation: null,
  });
}
export function beginDraftValidation(
  state: DraftState,
  context: PreviewContext,
  now: number,
): DraftState {
  const current = syncDraftState(state, context, now);
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    now < state.observedAtMs ||
    current.invalidation === 'INVALID_CONTEXT'
  )
    return current;
  const generation = current.generation + 1;
  const job = immutable({
    generation,
    context: current.context,
    input: current.input,
    startedAtMs: now,
  });
  return immutable({
    ...current,
    generation,
    phase: 'validating',
    job,
    result: null,
    invalidation: null,
  });
}
/** Only the current in-memory job can complete; stale/cloned/foreign jobs never resurrect a preview. */
export function finishDraftValidation(
  state: DraftState,
  job: ValidationJob,
  context: PreviewContext,
  now: number,
): DraftState {
  const current = syncDraftState(state, context, now);
  if (
    current.phase !== 'validating' ||
    current.job !== job ||
    current.generation !== job.generation
  )
    return current;
  const result = validateDraft(job.input, job.context, now);
  return immutable({
    ...current,
    phase: result.preview ? 'preview' : 'invalid',
    result,
    job: null,
  });
}
