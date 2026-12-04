'use client';
import { isMainnet } from '../copy';
import { useEffect, useRef, useState } from 'react';
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { ResetIcon } from '@radix-ui/react-icons';
import type { DisplayCandle } from '@stockperp/execution-client';

type OrderLine = { oid: number; limitPx: string; sz: string; side: string };
export function MarketChart({
  identity,
  candles,
  orders,
  loading,
  failed,
  language,
}: {
  identity: string;
  candles: DisplayCandle[];
  orders: OrderLine[];
  loading: boolean;
  failed: boolean;
  language: 'zh' | 'en';
}) {
  const host = useRef<HTMLDivElement>(null),
    api = useRef<IChartApi | null>(null),
    series = useRef<ISeriesApi<'Candlestick'> | null>(null),
    volume = useRef<ISeriesApi<'Histogram'> | null>(null),
    fitted = useRef(false);
  const [hover, setHover] = useState<DisplayCandle | null>(null);
  const currentBars = useRef(candles);
  currentBars.current = candles;
  useEffect(() => {
    if (!host.current) return;
    const styles = getComputedStyle(host.current);
    const color = (token: string) => styles.getPropertyValue('--sp-' + token).trim();
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: color('chart-background') },
        textColor: color('chart-axis'),
        fontFamily: 'Arial, sans-serif',
        fontSize: 12,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: color('chart-grid') },
        horzLines: { color: color('chart-grid') },
      },
      rightPriceScale: {
        borderColor: color('line-subtle'),
        scaleMargins: { top: 0.12, bottom: 0.22 },
      },
      timeScale: {
        borderColor: color('line-subtle'),
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 5,
      },
      crosshair: {
        vertLine: { color: color('chart-crosshair') },
        horzLine: { color: color('chart-crosshair') },
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
    });
    series.current = chart.addSeries(CandlestickSeries, {
      upColor: color('positive'),
      downColor: color('negative'),
      borderVisible: false,
      priceLineColor: color('chart-current-price'),
      wickUpColor: color('positive'),
      wickDownColor: color('negative'),
    });
    volume.current = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'volume' },
      priceLineVisible: false,
      lastValueVisible: false,
    });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    chart.subscribeCrosshairMove((p) =>
      setHover(currentBars.current.find((c) => c.t / 1000 === p.time) ?? null),
    );
    api.current = chart;
    fitted.current = false;
    return () => {
      chart.remove();
      api.current = null;
      series.current = null;
      volume.current = null;
    };
  }, [identity]);
  useEffect(() => {
    const precision = Math.min(
      8,
      Math.max(0, ...candles.map((c) => c.c.split('.')[1]?.length ?? 0)),
    );
    series.current?.applyOptions({
      priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
    });
    series.current?.setData(
      candles.map((c) => ({
        time: (c.t / 1000) as UTCTimestamp,
        open: Number(c.o),
        high: Number(c.h),
        low: Number(c.l),
        close: Number(c.c),
      })),
    );
    volume.current?.setData(
      candles.map((c) => ({
        time: (c.t / 1000) as UTCTimestamp,
        value: Number(c.v),
        color: Number(c.c) >= Number(c.o) ? '#57c69a73' : '#ee879173',
      })),
    );
    if (!fitted.current && candles.length) {
      api.current?.timeScale().fitContent();
      fitted.current = true;
    }
  }, [candles, identity]);
  useEffect(() => {
    const target = series.current;
    if (!target) return;
    const lines = orders.map((o) =>
      target.createPriceLine({
        price: Number(o.limitPx),
        color: host.current
          ? getComputedStyle(host.current).getPropertyValue('--sp-chart-order').trim()
          : '',
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: true,
        title: `${o.side === 'B' ? (language === 'zh' ? '買入' : 'Buy') : language === 'zh' ? '賣出' : 'Sell'} ${o.sz}`,
      }),
    );
    return () => lines.forEach((l) => target.removePriceLine(l));
  }, [orders, identity, language]);
  const bar = hover && candles.includes(hover) ? hover : candles.at(-1);
  return (
    <div
      className="sp-chart-frame"
      aria-label={
        language === 'zh'
          ? isMainnet
            ? '主網 K 線圖與成交量'
            : '測試網 K 線圖與成交量'
          : isMainnet
            ? 'Mainnet candlesticks and volume'
            : 'Testnet candlesticks and volume'
      }
    >
      <div className="sp-ohlc">
        {failed && candles.length > 0 && (
          <span className="sp-chart-warning" role="status">
            {language === 'zh' ? '更新中斷 · 顯示上次資料' : 'Update interrupted · retained data'}
          </span>
        )}
        {bar ? (
          <>
            <span>{new Date(bar.t).toISOString().slice(5, 16).replace('T', ' ')} UTC</span>
            <span>O {bar.o}</span>
            <span>H {bar.h}</span>
            <span>L {bar.l}</span>
            <span>C {bar.c}</span>
            <span>Vol {bar.v}</span>
          </>
        ) : (
          <span>{language === 'zh' ? '等待 K 線資料' : 'Waiting for candles'}</span>
        )}
      </div>
      <div ref={host} className="sp-chart-canvas" data-testid="market-chart" />
      {!candles.length && (
        <div className="sp-chart-empty">
          <strong>
            {loading
              ? language === 'zh'
                ? '正在讀取市場'
                : 'Loading market'
              : failed
                ? language === 'zh'
                  ? '圖表暫時無法更新'
                  : 'Chart unavailable'
                : language === 'zh'
                  ? '此期間尚無成交 K 線'
                  : 'No candles in this period'}
          </strong>
          <p>
            {language === 'zh'
              ? isMainnet
                ? '此時段暫無成交資料。'
                : '測試網成交可能稀疏；有資料時會自動顯示。'
              : isMainnet
                ? 'No trade data for this period.'
                : 'Testnet activity may be sparse. Data appears automatically.'}
          </p>
        </div>
      )}
      <button
        className="sp-chart-fit"
        aria-label={language === 'zh' ? '重設圖表範圍' : 'Reset chart range'}
        onClick={() => api.current?.timeScale().fitContent()}
      >
        <ResetIcon aria-hidden="true" />
      </button>
    </div>
  );
}
