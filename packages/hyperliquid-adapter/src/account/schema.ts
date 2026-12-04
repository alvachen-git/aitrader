import { z } from 'zod';
import { classifyAccountMode } from '@stockperp/domain';
import { parseInfoRequest, ReadOnlyViolation, type InfoRequest } from '../policy';

export const accountAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v) => v.toLowerCase());
export const accountDex = z.enum(['', 'xyz']);
const name = z.string().min(1).max(256);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const decimal = z
  .string()
  .max(256)
  .regex(/^-?\d+(?:\.\d+)?$/);
const positive = z
  .string()
  .max(256)
  .regex(/^\d+(?:\.\d+)?$/);
const optionalAmount = decimal.nullish().transform((v) => v ?? null);
const leverage = z.object({ type: name, value: integer.positive(), rawUsd: optionalAmount });
export type AccountRequest = Extract<InfoRequest, { user: string }>;
export function parseAccountRequest(input: unknown): AccountRequest {
  const parsed = parseInfoRequest('info', input);
  if (!('user' in parsed)) throw new ReadOnlyViolation('Account reader requires an address query.');
  return { ...parsed, user: accountAddress.parse(parsed.user) };
}
export type AccountIssue = { path: string; code: string };
export class AccountResponseError extends Error {
  readonly code = 'INVALID_ACCOUNT_RESPONSE';
  constructor() {
    super('INVALID_ACCOUNT_RESPONSE');
    this.name = 'AccountResponseError';
  }
}
export type AccountRow<T> = { value: T | null; issues: AccountIssue[]; coin: string | null };
function required<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AccountResponseError();
  return parsed.data;
}
function rows<T>(
  raw: unknown[],
  schema: z.ZodType<T>,
  identity: (v: T) => string,
): AccountRow<T>[] {
  const seen = new Set<string>();
  return raw.map((item) => {
    const parsed = schema.safeParse(item);
    const coin = z.object({ coin: name }).safeParse(item);
    if (!parsed.success)
      return {
        value: null,
        coin: coin.success ? coin.data.coin : null,
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
        })),
      };
    const key = identity(parsed.data);
    if (seen.has(key))
      return {
        value: null,
        coin: coin.success ? coin.data.coin : null,
        issues: [{ path: key, code: 'duplicate_identity' }],
      };
    seen.add(key);
    return { value: parsed.data, coin: coin.success ? coin.data.coin : null, issues: [] };
  });
}
function optional<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  path: string,
  issues: AccountIssue[],
): T | null {
  if (raw === undefined || raw === null) return null;
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  issues.push({ path, code: 'invalid_field' });
  return null;
}
const summarySchema = z.object({
  accountValue: optionalAmount,
  totalNtlPos: optionalAmount,
  totalRawUsd: optionalAmount,
  totalMarginUsed: optionalAmount,
});
export const positionSchema = z.object({
  coin: name,
  szi: decimal,
  entryPx: optionalAmount,
  unrealizedPnl: optionalAmount,
  marginUsed: optionalAmount,
  liquidationPx: optionalAmount,
  positionValue: optionalAmount,
  returnOnEquity: optionalAmount,
  leverage: leverage.nullish().transform((v) => v ?? null),
});
export const balanceSchema = z.object({
  coin: name,
  token: integer.nullish().transform((v) => v ?? null),
  total: decimal,
  hold: decimal,
  entryNtl: optionalAmount,
});
export const orderSchema = z.object({
  coin: name,
  oid: integer,
  side: z.enum(['A', 'B']),
  limitPx: positive,
  sz: positive,
  timestamp: integer,
  origSz: optionalAmount,
  isTrigger: z
    .boolean()
    .nullish()
    .transform((v) => v ?? null),
  isPositionTpsl: z
    .boolean()
    .nullish()
    .transform((v) => v ?? null),
  reduceOnly: z
    .boolean()
    .nullish()
    .transform((v) => v ?? null),
  orderType: name.nullish().transform((v) => v ?? null),
  triggerCondition: name.nullish().transform((v) => v ?? null),
  triggerPx: optionalAmount,
});
export type Position = z.infer<typeof positionSchema>;
export type Balance = z.infer<typeof balanceSchema>;
export type AccountOrder = z.infer<typeof orderSchema>;
export function decodeClearinghouse(raw: unknown, dex: '' | 'xyz') {
  const object = required(z.looseObject({ assetPositions: z.array(z.unknown()).max(5000) }), raw);
  const issues: AccountIssue[] = [];
  const unwrapped = object.assetPositions.map((item) => {
    const row = z.object({ type: z.literal('oneWay'), position: z.unknown() }).safeParse(item);
    return row.success ? row.data.position : item;
  });
  const positions = rows(
    unwrapped,
    positionSchema.refine((p) => belongsToDex(p.coin, dex), 'Wrong DEX'),
    (p) => p.coin,
  );
  return {
    positions,
    issues,
    marginSummary: optional(summarySchema, object.marginSummary, 'marginSummary', issues),
    crossMarginSummary: optional(
      summarySchema,
      object.crossMarginSummary,
      'crossMarginSummary',
      issues,
    ),
    withdrawable: optional(decimal, object.withdrawable, 'withdrawable', issues),
    crossMaintenanceMarginUsed: optional(
      decimal,
      object.crossMaintenanceMarginUsed,
      'crossMaintenanceMarginUsed',
      issues,
    ),
    time: optional(integer, object.time, 'time', issues),
  };
}
export function belongsToDex(coin: string, dex: '' | 'xyz') {
  return dex === 'xyz' ? coin.startsWith('xyz:') : !coin.includes(':');
}
export function decodeSpot(raw: unknown) {
  const object = required(z.object({ balances: z.array(z.unknown()).max(10000) }), raw);
  return {
    balances: rows(object.balances, balanceSchema, (b) =>
      b.token === null ? 'coin:' + b.coin : 'token:' + b.token,
    ),
  };
}
export function decodeOrders(raw: unknown, dex: '' | 'xyz') {
  return {
    orders: rows(
      required(z.array(z.unknown()).max(5000), raw),
      orderSchema.refine((o) => belongsToDex(o.coin, dex), 'Wrong DEX'),
      (o) => String(o.oid),
    ),
  };
}
export function decodeLimits(raw: unknown, user: string, coin: string) {
  const value = required(
    z.object({
      user: accountAddress,
      coin: name,
      leverage,
      maxTradeSzs: z.tuple([decimal, decimal]),
      availableToTrade: z.tuple([decimal, decimal]),
      markPx: optionalAmount,
    }),
    raw,
  );
  if (value.user !== user.toLowerCase() || value.coin !== coin) throw new AccountResponseError();
  return { ...value, directionSemantics: 'unconfirmed' as const };
}
export function decodeAccountResponse(request: AccountRequest, raw: unknown) {
  switch (request.type) {
    case 'userAbstraction': {
      const value = required(name, raw);
      return {
        type: request.type,
        data: { raw: value, mode: classifyAccountMode(value) },
      } as const;
    }
    case 'clearinghouseState':
      return { type: request.type, data: decodeClearinghouse(raw, request.dex) } as const;
    case 'spotClearinghouseState':
      return { type: request.type, data: decodeSpot(raw) } as const;
    case 'openOrders':
    case 'frontendOpenOrders':
      return { type: request.type, data: decodeOrders(raw, request.dex) } as const;
    case 'activeAssetData':
      return { type: request.type, data: decodeLimits(raw, request.user, request.coin) } as const;
  }
}
export type AccountResponse = ReturnType<typeof decodeAccountResponse>;
