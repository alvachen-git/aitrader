import { compareDecimalStrings as compareKnownDecimals } from '@stockperp/domain';
import { z } from 'zod';
import { parseInfoRequest, ReadOnlyViolation, type InfoRequest } from '../policy';

const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const positiveInteger = integer.refine((value) => value > 0);
const name = z.string().min(1).max(256);
const dexName = z.string().regex(/^[A-Za-z0-9_-]+$/);
const decimalPattern = /^-?\d+(?:\.\d+)?$/;
const decimal = z.string().max(256).regex(decimalPattern);
// Zod refinements can still run after a regex issue. Never pass unchecked text
// to Decimal: invalid fields must become issues, not escape as constructor errors.
function compareDecimalStrings(left: string, right: string): number {
  const valid = (value: string) =>
    typeof value === 'string' && value.length <= 256 && decimalPattern.test(value);
  return valid(left) && valid(right) ? compareKnownDecimals(left, right) : Number.NaN;
}
const nonnegative = decimal.refine((value) => compareDecimalStrings(value, '0') >= 0);
const positive = decimal.refine((value) => compareDecimalStrings(value, '0') > 0);

export type DecodeIssue = Readonly<{ path: string; code: string; message: string }>;
export type DecodedRow<T> = Readonly<{
  raw: unknown;
  value: T | null;
  issues: readonly DecodeIssue[];
}>;

export class PublicResponseError extends Error {
  readonly code = 'INVALID_PUBLIC_RESPONSE';
  constructor(readonly issues: readonly DecodeIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '));
    this.name = 'PublicResponseError';
  }
}

function issuesFrom(error: z.ZodError, path: string): DecodeIssue[] {
  return error.issues.map((issue) => ({
    path: [path, ...issue.path.map(String)].join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

function required<T>(schema: z.ZodType<T>, raw: unknown, path: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new PublicResponseError(issuesFrom(result.error, path));
  return result.data;
}

export function decodeRow<T>(schema: z.ZodType<T>, raw: unknown, path: string): DecodedRow<T> {
  const result = schema.safeParse(raw);
  return result.success
    ? { raw, value: result.data, issues: [] }
    : { raw, value: null, issues: issuesFrom(result.error, path) };
}

export const assetSchema = z.looseObject({
  name,
  szDecimals: integer.max(6),
  maxLeverage: positiveInteger,
  marginTableId: positiveInteger.optional(),
  marginMode: z.string().optional(),
  onlyIsolated: z.boolean().optional(),
  isDelisted: z.boolean().optional(),
});
export const marginTableSchema = z.tuple([
  positiveInteger,
  z.looseObject({
    marginTiers: z
      .array(z.looseObject({ lowerBound: nonnegative, maxLeverage: positiveInteger }))
      .min(1)
      .refine(
        (tiers) =>
          tiers.every((tier, index) => {
            const previous = tiers[index - 1];
            return previous
              ? compareDecimalStrings(tier.lowerBound, previous.lowerBound) > 0 &&
                  tier.maxLeverage <= previous.maxLeverage
              : compareDecimalStrings(tier.lowerBound, '0') === 0;
          }),
        'Tiers must start at zero, increase in notional and not increase in leverage.',
      ),
  }),
]);
export const tokenSchema = z.looseObject({
  index: integer,
  name,
  szDecimals: integer,
  weiDecimals: integer,
  tokenId: name,
});

function decodeMeta(raw: unknown) {
  const envelope = required(z.looseObject({ universe: z.array(z.unknown()) }), raw, 'meta');
  const tables = decodeRow(z.array(z.unknown()), envelope.marginTables, 'meta.marginTables');
  const collateral = decodeRow(integer, envelope.collateralToken, 'meta.collateralToken');
  return {
    universe: envelope.universe.map((row, index) =>
      decodeRow(assetSchema, row, `meta.universe.${index}`),
    ),
    marginTables: (tables.value ?? []).map((row, index) =>
      decodeRow(marginTableSchema, row, `meta.marginTables.${index}`),
    ),
    collateralToken: collateral.value,
    issues: [...tables.issues, ...collateral.issues],
    raw: envelope,
  };
}
export type DecodedMeta = ReturnType<typeof decodeMeta>;

const contextFields = {
  markPx: positive,
  oraclePx: positive,
  midPx: positive,
  prevDayPx: positive,
  funding: decimal,
  premium: decimal,
  openInterest: nonnegative,
  dayNtlVlm: nonnegative,
  dayBaseVlm: nonnegative,
};
export type ContextField = keyof typeof contextFields;
export type DecodedContext = Readonly<{
  values: Readonly<Record<ContextField, string | null>>;
  impactPxs: readonly [string, string] | null;
  issues: readonly DecodeIssue[];
  raw: unknown;
}>;

export function decodeContext(raw: unknown, index: number): DecodedContext {
  const row = decodeRow(z.record(z.string(), z.unknown()), raw, `contexts.${index}`);
  const issues = [...row.issues];
  const values = {} as Record<ContextField, string | null>;
  for (const field of Object.keys(contextFields) as ContextField[]) {
    const value = row.value?.[field];
    if (value === undefined || value === null) {
      values[field] = null;
      if (!['premium', 'midPx'].includes(field))
        issues.push({
          path: `contexts.${index}.${field}`,
          code: 'MISSING_FIELD',
          message: 'Field unavailable; no price substitution.',
        });
    } else {
      const parsed = decodeRow(contextFields[field], value, `contexts.${index}.${field}`);
      values[field] = parsed.value;
      issues.push(...parsed.issues);
    }
  }
  const impact = row.value?.impactPxs;
  const parsedImpact =
    impact === undefined || impact === null
      ? { value: null, issues: [] }
      : decodeRow(z.tuple([positive, positive]), impact, `contexts.${index}.impactPxs`);
  issues.push(...parsedImpact.issues);
  return { raw, values, impactPxs: parsedImpact.value, issues };
}

const bookSchema = z.looseObject({
  coin: name,
  time: integer,
  levels: z.tuple([
    z.array(z.looseObject({ px: positive, sz: positive, n: positiveInteger })),
    z.array(z.looseObject({ px: positive, sz: positive, n: positiveInteger })),
  ]),
});
const tradeSchema = z.looseObject({
  coin: name,
  side: z.enum(['A', 'B']),
  px: positive,
  sz: positive,
  time: integer,
  tid: integer,
  hash: name,
});
const candleSchema = z
  .looseObject({
    t: integer,
    T: integer,
    s: name,
    i: name,
    o: positive,
    h: positive,
    l: positive,
    c: positive,
    v: nonnegative,
    n: integer,
  })
  .refine(
    (bar) =>
      bar.T >= bar.t &&
      compareDecimalStrings(bar.h, bar.l) >= 0 &&
      [bar.o, bar.c].every(
        (value) =>
          compareDecimalStrings(value, bar.l) >= 0 && compareDecimalStrings(value, bar.h) <= 0,
      ),
    'Invalid candle time or OHLC range.',
  );

export type PublicInfoRequest = Exclude<InfoRequest, { user: string }>;
export function parsePublicInfoRequest(input: unknown): PublicInfoRequest {
  const request = parseInfoRequest('info', input);
  if ('user' in request)
    throw new ReadOnlyViolation('Public reader does not accept account queries.');
  return request;
}

function assertResponse(
  condition: boolean,
  path: string,
  code: string,
  message: string,
): asserts condition {
  if (!condition) throw new PublicResponseError([{ path, code, message }]);
}

/** Decode all nine public response kinds. Unknown fields survive in raw rows. */
export function decodePublicResponse(input: PublicInfoRequest, raw: unknown) {
  const request = parsePublicInfoRequest(input);
  switch (request.type) {
    case 'perpDexs': {
      const rows = required(z.array(z.unknown()), raw, 'perpDexs');
      return {
        type: request.type,
        data: rows.map((row, index) =>
          row === null
            ? null
            : decodeRow(z.looseObject({ name: dexName }), row, `perpDexs.${index}`),
        ),
      } as const;
    }
    case 'meta':
      return { type: request.type, data: decodeMeta(raw) } as const;
    case 'metaAndAssetCtxs': {
      const pair = required(z.tuple([z.unknown(), z.array(z.unknown())]), raw, 'metaAndAssetCtxs');
      const meta = decodeMeta(pair[0]);
      const aligned = meta.universe.length === pair[1].length;
      return {
        type: request.type,
        data: {
          meta,
          contexts: pair[1].map(decodeContext),
          aligned,
          issues: aligned
            ? []
            : [
                {
                  path: 'metaAndAssetCtxs',
                  code: 'CONTEXT_LENGTH_MISMATCH',
                  message: 'All context bindings withheld; never zip truncated arrays.',
                },
              ],
        },
      } as const;
    }
    case 'spotMeta': {
      const envelope = required(
        z.looseObject({ tokens: z.array(z.unknown()), universe: z.array(z.unknown()) }),
        raw,
        'spotMeta',
      );
      return {
        type: request.type,
        data: {
          tokens: envelope.tokens.map((row, index) =>
            decodeRow(tokenSchema, row, `spotMeta.tokens.${index}`),
          ),
          universe: envelope.universe.map((row, index) =>
            decodeRow(
              z.looseObject({
                tokens: z.tuple([integer, integer]),
                name,
                index: integer,
                isCanonical: z.boolean(),
              }),
              row,
              `spotMeta.universe.${index}`,
            ),
          ),
          raw: envelope,
        },
      } as const;
    }
    case 'l2Book': {
      if (raw === null) return { type: request.type, data: null } as const;
      const data = required(bookSchema, raw, 'l2Book');
      assertResponse(
        data.coin === request.coin,
        'l2Book.coin',
        'WRONG_MARKET',
        'Response coin differs from request.',
      );
      for (const [sideIndex, side] of data.levels.entries()) {
        assertResponse(
          side.every((level, index) => {
            const previous = side[index - 1];
            return (
              !previous ||
              (sideIndex === 0
                ? compareDecimalStrings(previous.px, level.px) > 0
                : compareDecimalStrings(previous.px, level.px) < 0)
            );
          }),
          'l2Book.levels',
          'INVALID_BOOK_ORDER',
          'Book must have unique, ordered levels.',
        );
      }
      const bid = data.levels[0][0];
      const ask = data.levels[1][0];
      assertResponse(
        !bid || !ask || compareDecimalStrings(bid.px, ask.px) < 0,
        'l2Book.levels',
        'CROSSED_BOOK',
        'Crossed or locked book cannot be used.',
      );
      return { type: request.type, data } as const;
    }
    case 'recentTrades': {
      const data = required(z.array(tradeSchema).max(2000), raw, 'recentTrades');
      assertResponse(
        data.every((trade) => trade.coin === request.coin),
        'recentTrades.coin',
        'WRONG_MARKET',
        'Response contains another market.',
      );
      return { type: request.type, data } as const;
    }
    case 'candleSnapshot': {
      const data = required(z.array(candleSchema).max(5000), raw, 'candleSnapshot');
      assertResponse(
        data.every((bar) => bar.s === request.req.coin && bar.i === request.req.interval),
        'candleSnapshot',
        'WRONG_SUBSCRIPTION',
        'Response market or interval differs from request.',
      );
      return { type: request.type, data } as const;
    }
    case 'perpsAtOpenInterestCap': {
      const data = required(z.array(name), raw, 'perpsAtOpenInterestCap');
      assertResponse(
        data.every((coin) =>
          request.dex ? coin.startsWith(`${request.dex}:`) : !coin.includes(':'),
        ),
        'perpsAtOpenInterestCap',
        'WRONG_DEX',
        'Response contains another DEX.',
      );
      return { type: request.type, data } as const;
    }
    case 'perpDexStatus':
      return {
        type: request.type,
        data: required(z.looseObject({ totalNetDeposit: decimal }), raw, 'perpDexStatus'),
      } as const;
  }
}
export type PublicResponse = ReturnType<typeof decodePublicResponse>;
export type ResponseOf<T extends PublicInfoRequest['type']> = Extract<PublicResponse, { type: T }>;
