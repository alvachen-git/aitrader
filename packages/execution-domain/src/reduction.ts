import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
import { compareExact, multiplyExact, normalizeDecimalInput, quantityStep } from './decimal';

/** Quantize down to exchange lot size. Percent shortcuts never round up into an increase. */
export function reductionQuantity(
  positionSize: string,
  percent: 25 | 50 | 75 | 100,
  decimals: number,
): string {
  quantityStep(decimals);
  if (![25, 50, 75, 100].includes(percent)) throw new Error('INVALID_PERCENT');
  const size = normalizeDecimalInput(positionSize.replace(/^-/, ''));
  if (!size) throw new Error('INVALID_POSITION');
  const [whole = '0', fraction = ''] = size.split('.');
  const scale = Math.max(decimals, fraction.length);
  const units =
    (BigInt(whole + fraction.padEnd(scale, '0')) * BigInt(percent)) /
    (100n * 10n ** BigInt(scale - decimals));
  const digits = units.toString().padStart(decimals + 1, '0');
  return normalizeDecimalInput(
    decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits,
  )!;
}
export function reductionIssue(
  position: string,
  quantity: string,
  decimals: number,
  price: string | null,
): 'quantity' | 'precision' | 'exceeds' | 'minimum' | 'maximum' | null {
  const q = normalizeDecimalInput(quantity);
  if (!q || compareExact(q, '0') === 0) return 'quantity';
  if ((q.split('.')[1]?.length ?? 0) > decimals) return 'precision';
  if (compareExact(q, position.replace(/^-/, '')) > 0) return 'exceeds';
  if (price && normalizeDecimalInput(price) && compareExact(price, '0') > 0) {
    const value = multiplyExact(q, price);
    if (compareExact(value, '10') < 0) return 'minimum';
    if (EXECUTION_PROFILE.network === 'testnet' && compareExact(value, '100') > 0) return 'maximum';
  }
  return null;
}
