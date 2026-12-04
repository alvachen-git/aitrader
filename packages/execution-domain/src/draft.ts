import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { z } from 'zod';
import { addressSchema, decimalSchema, positiveDecimalSchema, safeUnsigned } from './contracts';
import { testnetCacheKey, testnetReferenceSchema } from './environment';
import {
  compareExact,
  decimalPlaces,
  multiplyExact,
  normalizeDecimalInput,
  quantityStep,
  significantFigures,
} from './decimal';

/** Application freshness policies, not exchange guarantees. Every timestamp is caller supplied. */
export const PREVIEW_POLICY = Object.freeze({
  metadataMaxAgeMs: 300_000,
  bookMaxAgeMs: 30_000,
  accountMaxAgeMs: 15_000,
  previewMaxAgeMs: 30_000,
  minOpeningNotional: '10',
});
export const draftInputSchema = z.strictObject({
  side: z.enum(['buy', 'sell']),
  price: z.string().max(256),
  quantity: z.string().max(256),
  reduceOnly: z.boolean(),
});
export type DraftInput = Readonly<z.infer<typeof draftInputSchema>>;
export const EMPTY_DRAFT: DraftInput = Object.freeze({
  side: 'buy',
  price: '',
  quantity: '',
  reduceOnly: false,
});
const scopeSchema = z
  .strictObject({
    network: z.literal(EXECUTION_PROFILE.network),
    walletId: z.string().min(1).max(128).nullable(),
    account: addressSchema.transform((value) => value.toLowerCase()).nullable(),
  })
  .refine((value) => (value.walletId === null) === (value.account === null));
export const marginConstraintSchema = z.enum([
  'unspecified',
  'isolated_only',
  'strict_isolated',
  'unknown',
]);
export type MarginConstraint = z.infer<typeof marginConstraintSchema>;
export const previewContextSchema = z.strictObject({
  scope: scopeSchema,
  market: z.strictObject({
    reference: testnetReferenceSchema,
    szDecimals: safeUnsigned.max(6),
    maxLeverage: safeUnsigned.positive(),
    marginConstraint: marginConstraintSchema,
    isDelisted: z.boolean(),
    collateral: z.string().min(1),
  }),
  metadataReceivedAtMs: safeUnsigned,
  // The registry/book refresh generation also invalidates a preview while data is being reloaded.
  generation: safeUnsigned,
  book: z
    .strictObject({
      reference: testnetReferenceSchema,
      receivedAtMs: safeUnsigned,
      sourceAtMs: safeUnsigned,
      bid: positiveDecimalSchema.nullable(),
      ask: positiveDecimalSchema.nullable(),
    })
    .nullable(),
  account: z
    .strictObject({
      scope: scopeSchema,
      reference: testnetReferenceSchema,
      receivedAtMs: safeUnsigned,
      revision: z.string().min(1).max(128),
      mode: z.enum(['standard', 'unified', 'portfolio_margin', 'unknown']),
      marginType: z.enum(['cross', 'isolated', 'unknown']),
      leverage: safeUnsigned.positive().nullable(),
      positionSize: decimalSchema,
    })
    .nullable(),
  openingStatus: z.enum(['unknown', 'allowed', 'halted']),
});
export type PreviewContext = z.infer<typeof previewContextSchema>;
export type DraftIssue = Readonly<{
  code: string;
  field: 'price' | 'quantity' | 'market' | 'account' | 'book';
  detail?: string;
}>;
export type DraftPreview = Readonly<{
  reference: PreviewContext['market']['reference'];
  scope: PreviewContext['scope'];
  side: DraftInput['side'];
  price: string;
  quantity: string;
  reduceOnly: boolean;
  tif: 'Gtc';
  notional: string;
  quantityStep: string;
  bestBid: string | null;
  bestAsk: string | null;
  bookSourceAtMs: number | null;
  crossing: 'crosses' | 'rests' | 'unknown';
  marginConstraint: MarginConstraint;
  checkedAtMs: number;
  expiresAtMs: number;
  builderFee: '0';
  exchangeFee: 'unverified';
  submission: 'unavailable';
}>;
export type DraftValidation = Readonly<{
  errors: readonly DraftIssue[];
  warnings: readonly DraftIssue[];
  pending: readonly DraftIssue[];
  preview: DraftPreview | null;
  submission: 'unavailable';
}>;

export function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
}
export function parsePreviewContext(input: unknown): PreviewContext {
  return immutable(previewContextSchema.parse(input));
}
export function contextIdentity(context: PreviewContext): string {
  return JSON.stringify([context.scope, context.market.reference.key]);
}
export function contextFingerprint(context: PreviewContext): string {
  return JSON.stringify(previewContextSchema.parse(context));
}
function fresh(at: number, now: number, maxAge: number): boolean {
  return at <= now && now - at < maxAge;
}

/** Pure preflight only. It never emits an action/envelope or asserts sufficient margin. */
export function validateDraft(input: unknown, source: unknown, now: number): DraftValidation {
  const errors: DraftIssue[] = [],
    warnings: DraftIssue[] = [],
    pending: DraftIssue[] = [];
  const issue = (list: DraftIssue[], code: string, field: DraftIssue['field'], detail?: string) =>
    list.push(detail === undefined ? { code, field } : { code, field, detail });
  const contextResult = previewContextSchema.safeParse(source),
    inputResult = draftInputSchema.safeParse(input);
  if (!Number.isSafeInteger(now) || now < 0) issue(errors, 'INVALID_CLOCK', 'market');
  if (!contextResult.success) issue(errors, 'INVALID_CONTEXT', 'market');
  if (!inputResult.success) issue(errors, 'INVALID_DRAFT', 'market');
  if (errors.length || !contextResult.success || !inputResult.success)
    return immutable({ errors, warnings, pending, preview: null, submission: 'unavailable' });
  const context = contextResult.data,
    draft = inputResult.data,
    market = context.market;
  const price = normalizeDecimalInput(draft.price),
    quantity = normalizeDecimalInput(draft.quantity);
  if (!price || price === '0') issue(errors, 'INVALID_PRICE', 'price');
  if (!quantity || quantity === '0') issue(errors, 'INVALID_QUANTITY', 'quantity');
  if (price && price !== '0') {
    if (decimalPlaces(price) > 6 - market.szDecimals)
      issue(errors, 'PRICE_DECIMALS', 'price', String(6 - market.szDecimals));
    if (decimalPlaces(price) && significantFigures(price) > 5)
      issue(errors, 'PRICE_SIGNIFICANT_FIGURES', 'price');
  }
  if (quantity && decimalPlaces(quantity) > market.szDecimals)
    issue(errors, 'QUANTITY_DECIMALS', 'quantity', String(market.szDecimals));
  if (quantity && compareExact(quantity, quantityStep(market.szDecimals)) < 0)
    issue(errors, 'QUANTITY_BELOW_STEP', 'quantity', quantityStep(market.szDecimals));
  // Both operands are <= 128 characters; their product is exact and is not converted to Number.
  const notional = price && quantity ? multiplyExact(price, quantity) : null;
  if (
    notional &&
    (notional.length > 128 || compareExact(notional, PREVIEW_POLICY.minOpeningNotional) < 0)
  ) {
    if (notional.length > 128) issue(errors, 'NOTIONAL_TOO_LARGE', 'quantity');
    else if (draft.reduceOnly) issue(pending, 'REDUCE_MIN_NOTIONAL_UNVERIFIED', 'quantity');
    else issue(errors, 'MIN_NOTIONAL', 'quantity', PREVIEW_POLICY.minOpeningNotional);
  }
  if (!fresh(context.metadataReceivedAtMs, now, PREVIEW_POLICY.metadataMaxAgeMs))
    issue(errors, 'METADATA_STALE_OR_FUTURE', 'market');
  if (market.isDelisted) issue(errors, 'MARKET_DELISTED', 'market');
  if (market.marginConstraint === 'unknown') issue(errors, 'UNKNOWN_MARKET_MARGIN_MODE', 'market');
  if (market.marginConstraint === 'strict_isolated')
    issue(pending, 'STRICT_ISOLATED_UNVERIFIED', 'market');
  if (!draft.reduceOnly) {
    if (context.openingStatus === 'halted') issue(errors, 'OPENING_HALTED', 'market');
    if (context.openingStatus === 'unknown') issue(pending, 'OPENING_STATUS_UNVERIFIED', 'market');
  }

  const book = context.book;
  let usableBook = false;
  if (book && testnetCacheKey(book.reference) !== testnetCacheKey(market.reference))
    issue(errors, 'BOOK_CONTEXT_MISMATCH', 'book');
  else if (!book) issue(draft.reduceOnly ? warnings : errors, 'BOOK_UNAVAILABLE', 'book');
  else if (
    !fresh(book.receivedAtMs, now, PREVIEW_POLICY.bookMaxAgeMs) ||
    !fresh(book.sourceAtMs, now, PREVIEW_POLICY.bookMaxAgeMs)
  )
    issue(draft.reduceOnly ? warnings : errors, 'BOOK_STALE_OR_FUTURE', 'book');
  else if (book.bid && book.ask && compareExact(book.bid, book.ask) >= 0)
    issue(errors, 'CROSSED_BOOK', 'book');
  else {
    usableBook = true;
    if (!book.bid || !book.ask)
      issue(
        draft.reduceOnly ? warnings : errors,
        !book.bid && !book.ask ? 'BOOK_EMPTY' : 'BOOK_ONE_SIDED',
        'book',
      );
  }

  const account = context.account;
  if (!context.scope.account) issue(pending, 'ACCOUNT_NOT_CONNECTED', 'account');
  if (!account) {
    issue(pending, draft.reduceOnly ? 'POSITION_UNVERIFIED' : 'ACCOUNT_DATA_UNVERIFIED', 'account');
    if (market.marginConstraint === 'isolated_only')
      issue(pending, 'ISOLATED_ACCOUNT_REQUIRED', 'account');
  } else if (
    !context.scope.account ||
    JSON.stringify(account.scope) !== JSON.stringify(context.scope) ||
    testnetCacheKey(account.reference) !== testnetCacheKey(market.reference)
  )
    issue(errors, 'ACCOUNT_CONTEXT_MISMATCH', 'account');
  else if (!fresh(account.receivedAtMs, now, PREVIEW_POLICY.accountMaxAgeMs))
    issue(errors, 'ACCOUNT_STALE_OR_FUTURE', 'account');
  else {
    if (!['standard', 'unified'].includes(account.mode))
      issue(pending, 'ACCOUNT_MODE_UNVERIFIED', 'account');
    if (account.marginType === 'unknown')
      issue(pending, 'ACCOUNT_MARGIN_MODE_UNVERIFIED', 'account');
    if (
      ['isolated_only', 'strict_isolated'].includes(market.marginConstraint) &&
      account.marginType !== 'isolated'
    )
      issue(errors, 'ISOLATED_ACCOUNT_REQUIRED', 'account');
    if (account.leverage === null) issue(pending, 'LEVERAGE_UNVERIFIED', 'account');
    else if (account.leverage > market.maxLeverage)
      issue(errors, 'LEVERAGE_EXCEEDS_METADATA_LIMIT', 'account');
    if (draft.reduceOnly && quantity) {
      const magnitude = normalizeDecimalInput(account.positionSize.replace(/^-/, ''))!;
      const short = account.positionSize.startsWith('-') && magnitude !== '0';
      if (magnitude === '0') issue(errors, 'NO_POSITION_TO_REDUCE', 'quantity');
      else {
        if ((short && draft.side !== 'buy') || (!short && draft.side !== 'sell'))
          issue(errors, 'REDUCE_WRONG_SIDE', 'quantity');
        if (compareExact(quantity, magnitude) > 0)
          issue(errors, 'REDUCE_EXCEEDS_POSITION', 'quantity', magnitude);
      }
    }
  }
  // Never infer disposable funds or margin requirements from balance, leverage or book alone.
  issue(pending, 'RISK_AND_FEES_UNVERIFIED', 'account');
  const deadlines = [
    now + PREVIEW_POLICY.previewMaxAgeMs,
    context.metadataReceivedAtMs + PREVIEW_POLICY.metadataMaxAgeMs,
  ];
  if (usableBook && book)
    deadlines.push(
      book.receivedAtMs + PREVIEW_POLICY.bookMaxAgeMs,
      book.sourceAtMs + PREVIEW_POLICY.bookMaxAgeMs,
    );
  if (account) deadlines.push(account.receivedAtMs + PREVIEW_POLICY.accountMaxAgeMs);
  const opposite = draft.side === 'buy' ? book?.ask : book?.bid;
  const crossing =
    usableBook && opposite && price
      ? (
          draft.side === 'buy'
            ? compareExact(price, opposite) >= 0
            : compareExact(price, opposite) <= 0
        )
        ? 'crosses'
        : 'rests'
      : 'unknown';
  const preview: DraftPreview | null =
    !errors.length && price && quantity && notional
      ? {
          reference: market.reference,
          scope: context.scope,
          side: draft.side,
          price,
          quantity,
          reduceOnly: draft.reduceOnly,
          tif: 'Gtc',
          notional,
          quantityStep: quantityStep(market.szDecimals),
          bestBid: usableBook ? (book?.bid ?? null) : null,
          bestAsk: usableBook ? (book?.ask ?? null) : null,
          bookSourceAtMs: usableBook ? (book?.sourceAtMs ?? null) : null,
          crossing,
          marginConstraint: market.marginConstraint,
          checkedAtMs: now,
          expiresAtMs: Math.min(...deadlines),
          builderFee: '0',
          exchangeFee: 'unverified',
          submission: 'unavailable',
        }
      : null;
  return immutable({ errors, warnings, pending, preview, submission: 'unavailable' });
}
