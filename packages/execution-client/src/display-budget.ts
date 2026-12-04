// Shared across public display consumers in this tab, never across trade preflight or recovery.
// At most 30 requests/minute (600 at default weight 20), leaving headroom for account reads.
let starts: number[] = [];
export function reserveDisplayReads(count: number, now = Date.now()): number {
  starts = starts.filter((t) => t <= now && now - t < 60000);
  if (starts.length + count > 30) return Math.max(1, 60000 - (now - starts[0]!));
  starts.push(...Array<number>(count).fill(now));
  return 0;
}
