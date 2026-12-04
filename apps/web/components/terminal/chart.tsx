'use client';
import { useEffect, useRef, useState } from 'react';
import {
  createChart,
  CandlestickSeries,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type CandlestickData,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { TerminalSession } from '@stockperp/hyperliquid-adapter';
import type { Copy, Language } from './copy';
type Data = NonNullable<
  NonNullable<ReturnType<TerminalSession['getSnapshot']>['quote']>['data']
>['candles'];
export function PriceChart({
  candles,
  loading,
  interrupted,
  identity,
  language,
  t,
}: {
  candles: Data | undefined;
  loading: boolean;
  interrupted: boolean;
  identity: string;
  language: Language;
  t: Copy;
}) {
  const host = useRef<HTMLDivElement>(null),
    api = useRef<IChartApi | null>(null),
    series = useRef<ISeriesApi<'Candlestick'> | null>(null),
    previous = useRef<CandlestickData[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#111819' },
        textColor: '#91a09b',
        fontFamily: 'Arial, sans-serif',
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { vertLines: { color: '#1a2426' }, horzLines: { color: '#1d2829' } },
      rightPriceScale: { borderColor: '#2b3738' },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: '#2b3738',
        rightOffset: 5,
      },
      crosshair: { vertLine: { color: '#738780' }, horzLine: { color: '#738780' } },
    });
    api.current = chart;
    series.current = chart.addSeries(CandlestickSeries, {
      upColor: '#9eccb3',
      downColor: '#d98e81',
      wickUpColor: '#9eccb3',
      wickDownColor: '#d98e81',
      borderVisible: false,
      priceFormat: { type: 'price', precision: 4, minMove: 0.0001 },
    });
    previous.current = [];
    return () => {
      chart.remove();
      api.current = null;
      series.current = null;
      previous.current = [];
    };
  }, [identity]);
  useEffect(() => {
    api.current?.applyOptions({ localization: { locale: language } });
  }, [language, identity]);
  useEffect(() => {
    const values: CandlestickData[] = [];
    let unsafe = false;
    for (const c of candles?.data ?? []) {
      const prices = [c.o, c.h, c.l, c.c].map(Number);
      if (prices.some((v) => !Number.isFinite(v) || v <= 0 || v > Number.MAX_SAFE_INTEGER)) {
        unsafe = true;
        continue;
      }
      values.push({
        time: Math.floor(c.t / 1000) as UTCTimestamp,
        open: prices[0]!,
        high: prices[1]!,
        low: prices[2]!,
        close: prices[3]!,
      });
    }
    setFailed(unsafe);
    if (!series.current) return;
    const prev = previous.current;
    const unchangedPrefix =
      prev.length > 0 &&
      values.length >= prev.length &&
      prev.slice(0, -1).every((bar, i) => JSON.stringify(bar) === JSON.stringify(values[i]));
    try {
      if (unchangedPrefix && values[prev.length - 1]?.time === prev.at(-1)?.time) {
        for (const row of values.slice(prev.length - 1)) series.current.update(row);
      } else series.current.setData(values);
      if (!prev.length && values.length) api.current?.timeScale().fitContent();
      previous.current = values;
    } catch {
      setFailed(true);
      series.current.setData([]);
      previous.current = [];
    }
  }, [candles, identity]);
  return (
    <div className="terminal-chart-block">
      <div
        className="terminal-chart"
        ref={host}
        data-testid="price-chart"
        data-bars={candles?.data.length ?? 0}
        aria-label={t.chart}
      />
      {!candles?.data.length && (
        <p className="terminal-chart-empty" role="status">
          {loading
            ? t.chartLoading
            : interrupted || candles?.clock.error
              ? t.chartError
              : t.chartEmpty}
        </p>
      )}
      {failed && <p role="alert">{t.unsupportedChart}</p>}
      <div className="terminal-chart-foot">
        <span>{t.chartLimit} · UTC</span>
        <button onClick={() => api.current?.timeScale().fitContent()}>{t.fit}</button>
      </div>
      <p className="terminal-attribution">
        TradingView Lightweight Charts™ · Copyright (с) 2025 TradingView, Inc.{' '}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView
        </a>
      </p>
    </div>
  );
}
