import {
  positiveDecimalSchema,
  safeUnsigned,
  unsignedDecimalSchema,
} from '@stockperp/execution-domain';
import { z } from 'zod';

export const dexSlotsSchema = z.array(z.looseObject({ name: z.string().min(1) }).nullable());
export const metaSchema = z.looseObject({
  universe: z.array(
    z.looseObject({
      name: z.string().min(1),
      szDecimals: safeUnsigned.max(6),
      maxLeverage: safeUnsigned.positive(),
      marginTableId: safeUnsigned.optional(),
      onlyIsolated: z.boolean().optional(),
      marginMode: z.string().optional(),
      isDelisted: z.boolean().optional(),
      deployerFeeScale: unsignedDecimalSchema.optional(),
      growthMode: z.string().optional(),
    }),
  ),
  collateralToken: safeUnsigned,
  marginTables: z.array(
    z.tuple([
      safeUnsigned,
      z.looseObject({
        marginTiers: z
          .array(
            z.looseObject({
              lowerBound: unsignedDecimalSchema,
              maxLeverage: safeUnsigned.positive(),
            }),
          )
          .min(1),
      }),
    ]),
  ),
});
export const spotMetaSchema = z.looseObject({
  tokens: z.array(
    z.looseObject({
      name: z.string().min(1),
      index: safeUnsigned,
      szDecimals: safeUnsigned,
      weiDecimals: safeUnsigned,
      tokenId: z.string().min(1),
    }),
  ),
  universe: z.array(z.unknown()),
});
export const bookSchema = z.looseObject({
  coin: z.string().min(1),
  time: safeUnsigned,
  levels: z.tuple([
    z.array(
      z.looseObject({
        px: positiveDecimalSchema,
        sz: positiveDecimalSchema,
        n: safeUnsigned.positive(),
      }),
    ),
    z.array(
      z.looseObject({
        px: positiveDecimalSchema,
        sz: positiveDecimalSchema,
        n: safeUnsigned.positive(),
      }),
    ),
  ]),
});
function compare(a: string, b: string): number {
  const [ai = '', af = ''] = a.split('.');
  const [bi = '', bf = ''] = b.split('.');
  const scale = Math.max(af.length, bf.length);
  const left = BigInt(ai + af.padEnd(scale, '0'));
  const right = BigInt(bi + bf.padEnd(scale, '0'));
  return left < right ? -1 : left > right ? 1 : 0;
}
export function decodeTestnetBook(raw: unknown, coin: string) {
  if (raw === null) return null;
  const book = bookSchema.parse(raw);
  if (book.coin !== coin) throw new Error('WRONG_MARKET');
  for (const [sideIndex, side] of book.levels.entries())
    if (
      side.some((level, index) => {
        const previous = side[index - 1];
        return previous && compare(previous.px, level.px) !== (sideIndex === 0 ? 1 : -1);
      })
    )
      throw new Error('INVALID_BOOK_ORDER');
  const bid = book.levels[0][0];
  const ask = book.levels[1][0];
  if (bid && ask && compare(bid.px, ask.px) >= 0) throw new Error('CROSSED_BOOK');
  return book;
}
