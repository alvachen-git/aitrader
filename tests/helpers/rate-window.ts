import type { Page } from '@playwright/test';
/** Model a quiet minute between independent latency/UI samples. Never changes action quotas,
 * nonce, reservations or outcomes. Continuous-rate behavior uses separate unmodified-budget tests. */
export async function expireSyntheticReadWindow(
  page: Page,
  network: 'testnet' | 'mainnet' = 'testnet',
) {
  await page.evaluate(async (network) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(`stockperp-${network}-limits-v1`, 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('limits', 'readwrite');
      const store = tx.objectStore('limits'),
        r = store.get('ip');
      r.onsuccess = () => {
        if (r.result)
          store.put(
            {
              ...r.result,
              buckets: r.result.buckets.map((b: { at: number; weight: number }) => ({
                ...b,
                at: b.at - 65_000,
              })),
            },
            'ip',
          );
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, network);
}
