'use client';
import { useEffect, useRef, useState } from 'react';
import { recordMarketHealth } from './diagnostics';
import {
  TestnetPublicTransport,
  decodeDisplayQuotes,
  TestnetMarketStream,
  emptyMarket,
  reserveDisplayReads,
  type MarketSnapshot,
  type DisplayCoin,
  type CandleInterval,
  type DisplayQuote,
} from '@stockperp/execution-client';

export function useMarket(coin: DisplayCoin, interval: CandleInterval, watchlistOpen: boolean) {
  const [quotes, setQuotes] = useState<Partial<Record<DisplayCoin, DisplayQuote>>>({});
  const [chart, setChart] = useState<MarketSnapshot | null>(null);
  const key = coin + '/' + interval;
  const previousKey = useRef<string | null>(null);
  const watchlistUpdatedAt = useRef(0);
  useEffect(() => {
    // The selected market already has its own stream. Fetch other quotes only while choosing.
    if (!watchlistOpen) return;
    const transport = new TestnetPublicTransport();
    let disposed = false,
      active = false;
    let abort = new AbortController();
    const poll = async () => {
      if (document.hidden || active || disposed) return;
      // Reopening the picker does not invalidate quotes fetched by its previous opening.
      // Keep capacity for the newly selected market's baseline and freshness checks.
      if (Date.now() - watchlistUpdatedAt.current < 20000) return;
      if (reserveDisplayReads(2)) return;
      active = true;
      abort = new AbortController();
      const results = await Promise.allSettled(
        (['', 'xyz'] as const).map(async (dex) => {
          const snap = await transport.request(
            { type: 'metaAndAssetCtxs', dex },
            abort.signal,
            'background',
          );
          const rows = decodeDisplayQuotes(snap.data, dex, snap.receivedAtMs);
          if (!disposed && !abort.signal.aborted)
            setQuotes((old) => {
              const next = { ...old };
              for (const c of ['BTC', 'xyz:NVDA', 'xyz:TSLA', 'xyz:AMD'] as const)
                if ((c.startsWith('xyz:') ? 'xyz' : '') === dex) delete next[c];
              rows.forEach((r) => {
                next[r.coin] = r;
              });
              return next;
            });
        }),
      );
      if (!disposed && !abort.signal.aborted && results.every((r) => r.status === 'fulfilled'))
        watchlistUpdatedAt.current = Date.now();
      active = false;
    };
    const visibility = () => {
      if (document.hidden) abort.abort();
      else void poll();
    };
    // A quick selection needs no picker-only network work. Cancel before dispatch rather
    // than refunding requests that may already have reached the exchange.
    const opening = setTimeout(() => void poll(), 150);
    const timer = setInterval(() => void poll(), 20000);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      disposed = true;
      abort.abort();
      clearTimeout(opening);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [watchlistOpen]);
  useEffect(() => {
    const stream = new TestnetMarketStream(coin, interval, (snapshot) => {
      recordMarketHealth(snapshot);
      setChart(snapshot);
    });
    const visibility = () => stream.setPaused(document.hidden);
    stream.start(previousKey.current && previousKey.current !== key ? 'normal' : 'background');
    previousKey.current = key;
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stream.close();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [coin, interval, key]);
  const current = chart?.key === key ? chart : emptyMarket(coin, interval);
  return {
    quotes: current.quote ? { ...quotes, [coin]: current.quote } : quotes,
    chart: current,
  };
}
