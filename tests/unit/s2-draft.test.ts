import { describe, expect, it } from 'vitest';
import {
  compareExact,
  decimalPlaces,
  multiplyExact,
  normalizeDecimalInput,
  parsePreviewContext,
  PREVIEW_POLICY,
  quantityStep,
  significantFigures,
  validateDraft,
  type DraftInput,
  type PreviewContext,
} from '../../packages/execution-domain/src';
import fixture from '../fixtures/synthetic/execution/draft-context.json';
const now = fixture.now;
const draft = fixture.draft as DraftInput;
function context() {
  return parsePreviewContext(structuredClone(fixture.context));
}
function mutableContext(): PreviewContext {
  return structuredClone(context());
}
function errorCodes(result: ReturnType<typeof validateDraft>) {
  return result.errors.map((issue) => issue.code);
}

describe('exact decimal and protocol precision', () => {
  it.each([
    [' 001.2300 ', '1.23'],
    ['000', '0'],
    ['123456.00', '123456'],
    ['0.0000010', '0.000001'],
  ])('normalizes %s losslessly', (text, expected) => {
    expect(normalizeDecimalInput(text!)).toBe(expected);
  });
  it.each(['1e3', '+1', '-1', '1,000', '.1', '1.', 'Infinity', 'NaN', '1 2', '', '0'.repeat(129)])(
    'rejects malformed decimal %s',
    (text) => expect(normalizeDecimalInput(text)).toBeNull(),
  );
  it('multiplies and compares beyond Number precision without rounding', () => {
    expect(multiplyExact('0.1', '0.2')).toBe('0.02');
    expect(multiplyExact('9007199254740993', '0.000001')).toBe('9007199254.740993');
    expect(compareExact('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareExact('0.100', '0.1')).toBe(0);
    expect(compareExact('0.999999999999999999', '1')).toBe(-1);
    expect(decimalPlaces('0.001234')).toBe(6);
    expect(significantFigures('0.001234')).toBe(4);
    expect(quantityStep(0)).toBe('1');
    expect(quantityStep(6)).toBe('0.000001');
  });
  it.each([
    [0, '123456', true],
    [0, '12345.6', false],
    [0, '1234.5', true],
    [0, '1234.56', false],
    [0, '0.001234', true],
    [0, '0.0012345', false],
    [1, '0.01234', true],
    [1, '0.012345', false],
    [3, '123.45', true],
    [3, '123.456', false],
    [6, '1', true],
    [6, '1.1', false],
    [3, '123456.00', true],
  ] as const)('perp szDecimals %s price %s valid=%s', (szDecimals, price, valid) => {
    const ctx = mutableContext();
    ctx.market.szDecimals = szDecimals;
    const result = validateDraft({ ...draft, price, quantity: '1000000' }, ctx, now);
    expect(result.errors.some((issue) => issue.field === 'price')).toBe(!valid);
  });
  it('validates both size granularity and exact minimum notional boundary', () => {
    const ctx = mutableContext();
    ctx.market.szDecimals = 3;
    expect(
      errorCodes(validateDraft({ ...draft, price: '100', quantity: '0.099' }, ctx, now)),
    ).toContain('MIN_NOTIONAL');
    expect(
      validateDraft({ ...draft, price: '100', quantity: '0.10000' }, ctx, now).preview,
    ).toMatchObject({ price: '100', quantity: '0.1', notional: '10' });
    expect(
      errorCodes(validateDraft({ ...draft, price: '100', quantity: '0.1001' }, ctx, now)),
    ).toContain('QUANTITY_DECIMALS');
    expect(errorCodes(validateDraft({ ...draft, quantity: '0.0001' }, ctx, now))).toContain(
      'QUANTITY_BELOW_STEP',
    );
    expect(
      errorCodes(
        validateDraft({ ...draft, price: '9'.repeat(128), quantity: '9'.repeat(128) }, ctx, now),
      ),
    ).toContain('NOTIONAL_TOO_LARGE');
  });
  it.each(['0', '-1', '1e2', '1,2', '', 'NaN'])(
    'never previews invalid price or quantity %s',
    (value) => {
      expect(validateDraft({ ...draft, price: value }, context(), now).preview).toBeNull();
      expect(validateDraft({ ...draft, quantity: value }, context(), now).preview).toBeNull();
    },
  );
});

describe('S2-02 context, freshness and readiness distinctions', () => {
  it('produces an immutable local preview and never a submission permission', () => {
    const result = validateDraft(draft, context(), now);
    expect(result.preview).toMatchObject({
      price: '60000',
      quantity: '0.001',
      notional: '60',
      crossing: 'rests',
      builderFee: '0',
      exchangeFee: 'unverified',
      submission: 'unavailable',
    });
    expect(result.pending.map((issue) => issue.code)).toEqual(['RISK_AND_FEES_UNVERIFIED']);
    expect(Object.isFrozen(result.preview?.reference.key)).toBe(true);
    expect(result.preview?.expiresAtMs).toBe(
      fixture.context.account.receivedAtMs + PREVIEW_POLICY.accountMaxAgeMs,
    );
  });
  it.each(['standard', 'unified'] as const)(
    'accepts known account mode %s without claiming sufficient margin',
    (mode) => {
      const ctx = mutableContext();
      ctx.account!.mode = mode;
      const result = validateDraft(draft, ctx, now);
      expect(result.preview).not.toBeNull();
      expect(result.submission).toBe('unavailable');
    },
  );
  it('public preview keeps account, opening status and risk/fees explicitly unverified', () => {
    const ctx = mutableContext();
    ctx.scope = { network: 'testnet', walletId: null, account: null };
    ctx.account = null;
    ctx.openingStatus = 'unknown';
    const result = validateDraft(draft, ctx, now);
    expect(result.preview).not.toBeNull();
    expect(result.pending.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'ACCOUNT_NOT_CONNECTED',
        'ACCOUNT_DATA_UNVERIFIED',
        'OPENING_STATUS_UNVERIFIED',
        'RISK_AND_FEES_UNVERIFIED',
      ]),
    );
  });
  it.each(['metadata', 'bookReceipt', 'bookSource', 'account', 'future'] as const)(
    'rejects stale/future %s',
    (kind) => {
      const ctx = mutableContext();
      if (kind === 'metadata') ctx.metadataReceivedAtMs = now - PREVIEW_POLICY.metadataMaxAgeMs;
      if (kind === 'bookReceipt') ctx.book!.receivedAtMs = now - PREVIEW_POLICY.bookMaxAgeMs;
      if (kind === 'bookSource') ctx.book!.sourceAtMs = now - PREVIEW_POLICY.bookMaxAgeMs;
      if (kind === 'account') ctx.account!.receivedAtMs = now - PREVIEW_POLICY.accountMaxAgeMs;
      if (kind === 'future') ctx.book!.sourceAtMs = now + 1;
      expect(validateDraft(draft, ctx, now).preview).toBeNull();
    },
  );
  it.each([
    'network',
    'bookAsset',
    'bookRevision',
    'bookCoin',
    'accountAddress',
    'wallet',
    'accountMarket',
  ])('rejects mismatched %s', (kind) => {
    const ctx = mutableContext();
    if (kind === 'network') Object.assign(ctx.scope, { network: 'mainnet' });
    if (kind === 'bookAsset') ctx.book!.reference.assetId += 1;
    if (kind === 'bookRevision') ctx.book!.reference.revision = 'b'.repeat(64);
    if (kind === 'bookCoin') ctx.book!.reference.key.coin = 'ETH';
    if (kind === 'accountAddress')
      ctx.account!.scope.account = '0x0000000000000000000000000000000000000002';
    if (kind === 'wallet') ctx.account!.scope.walletId = 'different-wallet';
    if (kind === 'accountMarket') ctx.account!.reference.key.coin = 'ETH';
    expect(validateDraft(draft, ctx, now).preview).toBeNull();
  });
  it.each(['absent', 'empty', 'oneSided', 'crossed'])(
    'blocks ordinary-order preview for %s books',
    (kind) => {
      const ctx = mutableContext();
      if (kind === 'absent') ctx.book = null;
      if (kind === 'empty') {
        ctx.book!.bid = null;
        ctx.book!.ask = null;
      }
      if (kind === 'oneSided') ctx.book!.ask = null;
      if (kind === 'crossed') ctx.book!.ask = '59999';
      expect(validateDraft(draft, ctx, now).preview).toBeNull();
    },
  );
  it('computes crossing from the opposite side only, without promising fills', () => {
    expect(validateDraft({ ...draft, price: '60010' }, context(), now).preview?.crossing).toBe(
      'crosses',
    );
    expect(validateDraft({ ...draft, side: 'sell' }, context(), now).preview?.crossing).toBe(
      'crosses',
    );
    expect(
      validateDraft({ ...draft, side: 'sell', price: '60011' }, context(), now).preview?.crossing,
    ).toBe('rests');
  });
  it('handles delisting, halted opens, isolated restrictions, unknown mode and leverage limits', () => {
    const ctx = mutableContext();
    ctx.market.isDelisted = true;
    expect(errorCodes(validateDraft(draft, ctx, now))).toContain('MARKET_DELISTED');
    ctx.market.isDelisted = false;
    ctx.openingStatus = 'halted';
    expect(errorCodes(validateDraft(draft, ctx, now))).toContain('OPENING_HALTED');
    ctx.openingStatus = 'allowed';
    ctx.market.marginConstraint = 'isolated_only';
    expect(errorCodes(validateDraft(draft, ctx, now))).toContain('ISOLATED_ACCOUNT_REQUIRED');
    ctx.account!.marginType = 'isolated';
    expect(validateDraft(draft, ctx, now).preview).not.toBeNull();
    ctx.market.marginConstraint = 'strict_isolated';
    expect(validateDraft(draft, ctx, now).pending.map((v) => v.code)).toContain(
      'STRICT_ISOLATED_UNVERIFIED',
    );
    ctx.market.marginConstraint = 'unknown';
    expect(errorCodes(validateDraft(draft, ctx, now))).toContain('UNKNOWN_MARKET_MARGIN_MODE');
    ctx.market.marginConstraint = 'unspecified';
    ctx.account!.leverage = 41;
    expect(errorCodes(validateDraft(draft, ctx, now))).toContain('LEVERAGE_EXCEEDS_METADATA_LIMIT');
    ctx.account!.leverage = null;
    ctx.account!.marginType = 'unknown';
    ctx.account!.mode = 'portfolio_margin';
    expect(validateDraft(draft, ctx, now).pending.map((v) => v.code)).toEqual(
      expect.arrayContaining([
        'LEVERAGE_UNVERIFIED',
        'ACCOUNT_MARGIN_MODE_UNVERIFIED',
        'ACCOUNT_MODE_UNVERIFIED',
      ]),
    );
  });
  it('rejects unexpected draft fields and unsupported wire operations without calling any wallet', () => {
    expect(validateDraft({ ...draft, network: 'mainnet' }, context(), now).preview).toBeNull();
    expect(validateDraft({ ...draft, tif: 'Ioc' }, context(), now).preview).toBeNull();
    expect(validateDraft(draft, context(), Number.NaN).preview).toBeNull();
  });
});

describe('reduce-only validation does not fabricate a position or hide risk-management previews', () => {
  const reduce: DraftInput = { ...draft, side: 'sell', reduceOnly: true };
  it('requires opposite side and never clips size or reverses position', () => {
    expect(validateDraft({ ...reduce, quantity: '0.5' }, context(), now).preview?.quantity).toBe(
      '0.5',
    );
    expect(errorCodes(validateDraft({ ...reduce, side: 'buy' }, context(), now))).toContain(
      'REDUCE_WRONG_SIDE',
    );
    expect(errorCodes(validateDraft({ ...reduce, quantity: '0.50001' }, context(), now))).toContain(
      'REDUCE_EXCEEDS_POSITION',
    );
    const ctx = mutableContext();
    ctx.account!.positionSize = '-0.5';
    expect(validateDraft({ ...reduce, side: 'buy' }, ctx, now).preview).not.toBeNull();
    expect(errorCodes(validateDraft(reduce, ctx, now))).toContain('REDUCE_WRONG_SIDE');
    ctx.account!.positionSize = '-0.0';
    expect(errorCodes(validateDraft(reduce, ctx, now))).toContain('NO_POSITION_TO_REDUCE');
  });
  it.each(['absent', 'oneSided', 'empty', 'stale'])(
    'keeps reduction math visible for %s quotes with explicit warnings',
    (kind) => {
      const ctx = mutableContext();
      ctx.openingStatus = 'halted';
      if (kind === 'absent') ctx.book = null;
      if (kind === 'oneSided') ctx.book!.ask = null;
      if (kind === 'empty') {
        ctx.book!.bid = null;
        ctx.book!.ask = null;
      }
      if (kind === 'stale') ctx.book!.sourceAtMs = now - 60_000;
      const result = validateDraft(reduce, ctx, now);
      expect(result.preview).not.toBeNull();
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(result.preview!.expiresAtMs).toBeGreaterThan(now);
      expect(result.submission).toBe('unavailable');
    },
  );
  it('does not claim unverified dust-close exception or unknown positions are ready to submit', () => {
    const result = validateDraft({ ...reduce, quantity: '0.00001' }, context(), now);
    expect(result.pending.map((v) => v.code)).toContain('REDUCE_MIN_NOTIONAL_UNVERIFIED');
    const ctx = mutableContext();
    ctx.account = null;
    expect(validateDraft(reduce, ctx, now).pending.map((v) => v.code)).toContain(
      'POSITION_UNVERIFIED',
    );
  });
});
