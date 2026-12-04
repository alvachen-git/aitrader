import { fillsSchema } from '@stockperp/execution-domain';

/** A bounded account-wide recent feed, separate from local intent recovery and money checks. */
export function decodeRecentFills(input: unknown) {
  const rows = fillsSchema.max(2000).parse(input);
  if (rows.some((row) => row.time > Date.now() + 5000)) throw new Error('INVALID_RECENT_FILL_TIME');
  const unique = new Map<string, (typeof rows)[number]>();
  for (const row of rows) unique.set(`${row.coin}:${row.oid}:${row.tid}`, row);
  return {
    rows: [...unique.values()].sort((a, b) => b.time - a.time || b.tid - a.tid),
    atLimit: rows.length === 2000,
  };
}
