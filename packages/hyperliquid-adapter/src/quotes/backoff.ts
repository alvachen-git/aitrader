export function reconnectDelay(attempt: number, random = Math.random): number {
  return Math.min(
    30_000,
    Math.round(
      Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)) *
        (0.8 + Math.min(1, Math.max(0, random())) * 0.4),
    ),
  );
}
