'use client';
import { useState } from 'react';
import type { TerminalSession, AccountSourceKey } from '@stockperp/hyperliquid-adapter';
import { raw, utc, statusLabel, type Copy } from './copy';
type View = ReturnType<TerminalSession['getSnapshot']>['account'];
function Source({ view, name, t }: { view: View; name: AccountSourceKey; t: Copy }) {
  const s = view.sources[name];
  return (
    <p className={'terminal-source health-' + s.health} data-testid={'terminal-source-' + name}>
      {statusLabel(s.health, t)} · {s.origin?.toUpperCase() ?? '—'} · {t.observed}{' '}
      {utc(s.receivedAtMs)} UTC · {t.sourceTime}{' '}
      {s.sourceEventAtMs === null ? t.notProvided : utc(s.sourceEventAtMs)}
      {s.error ? ' · ' + s.error : ''}
    </p>
  );
}
function Table({ headings, children }: { headings: string[]; children: React.ReactNode }) {
  return (
    <div className="terminal-table-scroll" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {headings.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export function AccountPanel({
  view,
  session,
  t,
}: {
  view: View | undefined;
  session: TerminalSession | null;
  t: Copy;
}) {
  const [tab, setTab] = useState<'balances' | 'positions' | 'orders'>('positions');
  return (
    <section className="terminal-account" aria-label={t.account}>
      <div className="terminal-panel-head">
        <div className="terminal-tabs" role="group" aria-label={t.account}>
          {(['positions', 'orders', 'balances'] as const).map((name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
              {t[name]}
            </button>
          ))}
        </div>
        <span className="terminal-muted">
          {t.account} · {statusLabel(view?.connection, t)}
        </span>
      </div>
      <p className="terminal-muted terminal-account-scope">{t.accountScope}</p>
      {!view?.address ? (
        <div className="terminal-account-empty">
          <span className="terminal-empty-mark">◎</span>
          <p>{t.connectHint}</p>
          <small>{t.accountNotice}</small>
        </div>
      ) : (
        <>
          <div className="terminal-account-summary">
            <div>
              <span>{t.accountMode}</span>
              <strong data-testid="terminal-account-mode">
                {view.effectiveMode}{' '}
                <small>
                  ({t.rawMode}: {raw(view.sources.mode.data?.raw)})
                </small>
              </strong>
            </div>
            <p className="terminal-address" data-testid="terminal-address">
              {view.address}
            </p>
            <button
              onClick={() => void session?.wallet.recheck().then(() => session.account.refresh())}
            >
              {t.refresh}
            </button>
          </div>
          <Source view={view} name="mode" t={t} />
          {!view.modeSupported && (
            <p className="terminal-warning" role="status">
              {t.modeLimited}
            </p>
          )}
          <p className="terminal-muted">
            {t.nonAtomic} {raw(view.sourceSkewMs)} ms · {t.accountNotice}
          </p>
          {tab === 'balances' && (
            <div className="terminal-balances">
              {view.effectiveMode === 'standard' && (
                <>
                  <p>{t.standardNote}</p>
                  {(['native', 'xyz'] as const).map((dex) => (
                    <section
                      key={dex}
                      className="terminal-balance-line"
                      data-testid={'terminal-balance-' + dex}
                    >
                      <h3>{t[dex]}</h3>
                      <dl>
                        <div>
                          <dt>{t.accountValue}</dt>
                          <dd>{raw(view.sources[dex].data?.marginSummary?.accountValue)}</dd>
                        </div>
                        <div>
                          <dt>{t.withdrawable}</dt>
                          <dd>{raw(view.sources[dex].data?.withdrawable)}</dd>
                        </div>
                      </dl>
                      <Source view={view} name={dex} t={t} />
                    </section>
                  ))}
                </>
              )}
              {(view.effectiveMode === 'unified' || view.effectiveMode === 'portfolio_margin') && (
                <p>{t.unifiedNote}</p>
              )}
              <h3>{t.spot}</h3>
              <Source view={view} name="spot" t={t} />
              {!view.sources.spot.data ? (
                <p>{t.sourceLoading}</p>
              ) : !view.sources.spot.data.balances.length ? (
                <p>{t.emptyBalances}</p>
              ) : (
                <Table headings={[t.token, t.total, t.hold]}>
                  {view.sources.spot.data.balances.map((row, i) =>
                    row.value ? (
                      <tr key={i}>
                        <td>
                          {row.value.coin} / {raw(row.value.token)}
                        </td>
                        <td>{row.value.total}</td>
                        <td>{row.value.hold}</td>
                      </tr>
                    ) : (
                      <tr key={i}>
                        <td colSpan={3}>
                          {t.invalidRow}: {row.coin ?? '—'}
                        </td>
                      </tr>
                    ),
                  )}
                </Table>
              )}
            </div>
          )}
          {tab === 'positions' && (
            <>
              <p className="terminal-muted">{t.allMarkets}</p>
              {(['xyz', 'native'] as const).map((dex) => (
                <section
                  key={dex}
                  className="terminal-account-dex"
                  data-testid={'terminal-positions-' + dex}
                >
                  <h3>{t[dex]}</h3>
                  <Source view={view} name={dex} t={t} />
                  {!view.sources[dex].data ? (
                    <p>{t.sourceLoading}</p>
                  ) : !view.sources[dex].data.positions.length ? (
                    <p>{t.emptyPositions}</p>
                  ) : (
                    <Table
                      headings={[
                        t.symbol,
                        t.size,
                        t.entry,
                        t.pnl,
                        t.margin,
                        t.liquidation,
                        t.leverage,
                      ]}
                    >
                      {view.sources[dex].data.positions.map((row, i) =>
                        row.value ? (
                          <tr key={i}>
                            <td>{row.value.coin}</td>
                            <td>{row.value.szi}</td>
                            <td>{raw(row.value.entryPx)}</td>
                            <td
                              className={
                                row.value.unrealizedPnl?.startsWith('-') ? 'terminal-down' : ''
                              }
                            >
                              {raw(row.value.unrealizedPnl)}
                            </td>
                            <td>{raw(row.value.marginUsed)}</td>
                            <td>{raw(row.value.liquidationPx)}</td>
                            <td>
                              {row.value.leverage
                                ? row.value.leverage.type + ' / ' + row.value.leverage.value + '×'
                                : '—'}
                            </td>
                          </tr>
                        ) : (
                          <tr key={i}>
                            <td colSpan={7}>
                              {t.invalidRow}: {row.coin ?? '—'}
                            </td>
                          </tr>
                        ),
                      )}
                    </Table>
                  )}
                </section>
              ))}
            </>
          )}
          {tab === 'orders' && (
            <>
              <p className="terminal-muted">
                {t.allMarkets} {t.nativeOrders}
              </p>
              {(['xyz', 'native'] as const).map((dex) => {
                const name = dex === 'xyz' ? 'xyzOrders' : 'nativeOrders',
                  source = view.sources[name];
                return (
                  <section
                    key={dex}
                    className="terminal-account-dex"
                    data-testid={'terminal-orders-' + dex}
                  >
                    <h3>{t[dex]}</h3>
                    <Source view={view} name={name} t={t} />
                    {!source.data ? (
                      <p>{t.sourceLoading}</p>
                    ) : !source.data.orders.length ? (
                      <p>{t.emptyOrders}</p>
                    ) : (
                      <Table
                        headings={[
                          t.symbol,
                          t.side,
                          t.price,
                          t.size,
                          t.type,
                          t.trigger,
                          t.reduce,
                          'ID',
                        ]}
                      >
                        {source.data.orders.map((row, i) =>
                          row.value ? (
                            <tr key={i}>
                              <td>{row.value.coin}</td>
                              <td>{row.value.side === 'B' ? t.buy : t.sell}</td>
                              <td>{row.value.limitPx}</td>
                              <td>{row.value.sz}</td>
                              <td>{raw(row.value.orderType)}</td>
                              <td>
                                {raw(row.value.triggerCondition)} / {raw(row.value.triggerPx)}
                              </td>
                              <td>
                                {row.value.reduceOnly == null
                                  ? '—'
                                  : row.value.reduceOnly
                                    ? t.yes
                                    : t.no}
                              </td>
                              <td>{row.value.oid}</td>
                            </tr>
                          ) : (
                            <tr key={i}>
                              <td colSpan={8}>
                                {t.invalidRow}: {row.coin ?? '—'}
                              </td>
                            </tr>
                          ),
                        )}
                      </Table>
                    )}
                  </section>
                );
              })}
            </>
          )}
        </>
      )}
    </section>
  );
}
