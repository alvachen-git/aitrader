/** Bounded fixed-point arithmetic. No Number conversion, rounding or exponent notation. */
export function normalizeDecimalInput(input: string): string | null {
  const text = input.trim();
  if (text.length > 128 || !/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole = '', fraction = ''] = text.split('.');
  const integer = whole.replace(/^0+(?=\d)/, '');
  const decimals = fraction.replace(/0+$/, '');
  return integer + (decimals ? '.' + decimals : '');
}
function fixed(value: string) {
  const normalized = normalizeDecimalInput(value);
  if (normalized === null) throw new Error('INVALID_DECIMAL');
  const [whole = '', fraction = ''] = normalized.split('.');
  return { units: BigInt(whole + fraction), scale: fraction.length };
}
function fromFixed(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, '0');
  if (!scale) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}
export function compareExact(left: string, right: string): -1 | 0 | 1 {
  const a = fixed(left),
    b = fixed(right);
  const scale = Math.max(a.scale, b.scale);
  const x = a.units * 10n ** BigInt(scale - a.scale),
    y = b.units * 10n ** BigInt(scale - b.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}
export function multiplyExact(left: string, right: string): string {
  const a = fixed(left),
    b = fixed(right);
  return fromFixed(a.units * b.units, a.scale + b.scale);
}
export function decimalPlaces(value: string): number {
  return value.split('.')[1]?.length ?? 0;
}
export function significantFigures(value: string): number {
  return value.replace('.', '').replace(/^0+/, '').length;
}
export function quantityStep(szDecimals: number): string {
  if (!Number.isInteger(szDecimals) || szDecimals < 0 || szDecimals > 6)
    throw new Error('INVALID_SIZE_DECIMALS');
  return szDecimals === 0 ? '1' : '0.' + '0'.repeat(szDecimals - 1) + '1';
}

export function addExact(left: string, right: string): string {
  const a = fixed(left),
    b = fixed(right),
    scale = Math.max(a.scale, b.scale);
  return fromFixed(
    a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale),
    scale,
  );
}
/** Fees may be rebates. Keep order-size arithmetic unsigned and handle signed totals separately. */
export function addSignedExact(left: string, right: string): string {
  const a = fixed(left.startsWith('-') ? left.slice(1) : left);
  const b = fixed(right.startsWith('-') ? right.slice(1) : right);
  const scale = Math.max(a.scale, b.scale);
  const units =
    a.units * (left.startsWith('-') ? -1n : 1n) * 10n ** BigInt(scale - a.scale) +
    b.units * (right.startsWith('-') ? -1n : 1n) * 10n ** BigInt(scale - b.scale);
  return (units < 0n ? '-' : '') + fromFixed(units < 0n ? -units : units, scale);
}
export function subtractExact(left: string, right: string): string {
  const a = fixed(left),
    b = fixed(right),
    scale = Math.max(a.scale, b.scale);
  const result =
    a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale);
  if (result < 0n) throw new Error('NEGATIVE_DIFFERENCE');
  return fromFixed(result, scale);
}
