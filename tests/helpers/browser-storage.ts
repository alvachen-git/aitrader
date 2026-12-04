import { expect, type Page } from '@playwright/test';

/** Only public definitions and explicitly listed UI preferences may live in Web Storage. */
export async function expectPublicStorageOnly(page: Page, preferences: string[] = []) {
  const storage = await page.evaluate(() => ({
    local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
    session: Object.keys(sessionStorage),
  }));
  expect(storage.session).toEqual([]);
  const requests = [
    { type: 'perpDexs' },
    { type: 'meta', dex: '' },
    { type: 'meta', dex: 'xyz' },
    { type: 'spotMeta' },
  ];
  const allowed = new Map(
    requests.map((request) => [
      'stockperp:testnet:instruments:v1:' + JSON.stringify(request),
      request,
    ]),
  );
  for (const [key, raw] of Object.entries(storage.local)) {
    if (preferences.includes(key)) continue;
    expect(allowed.has(key), `unexpected persistent key: ${key}`).toBe(true);
    const cached = JSON.parse(raw!);
    expect(cached.request).toEqual(allowed.get(key));
    expect(cached.network).toBe('testnet');
    expect(cached.endpoint).toBe('https://api.hyperliquid-testnet.xyz/info');
    expect(Object.keys(cached).sort()).toEqual(
      ['network', 'endpoint', 'request', 'startedAtMs', 'receivedAtMs', 'data'].sort(),
    );
  }
  for (const preference of preferences) expect(Object.keys(storage.local)).toContain(preference);
}
