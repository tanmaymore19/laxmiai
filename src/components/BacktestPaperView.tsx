import React, { useMemo, useState } from 'react';
import { FlaskConical, Pause, Play, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import {
  formatCryptoQty,
  formatInr,
  formatSignedInr,
} from '../utils/format';

export function BacktestPaperView() {
  const {
    selectedBroker,
    autoPilot,
    strategyRankings,
    loadingStrategies,
    refreshStrategies,
    paperTrading,
    updatingPaper,
    togglePaperTrading,
    resetPaperTrading,
  } = useTradingWorkspace();

  const [activeTab, setActiveTab] = useState<'paper' | 'backtest'>('paper');
  const [virtualCapInput, setVirtualCapInput] = useState<string>('10000');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const highlighted = strategyRankings[selectedIndex] ?? strategyRankings[0] ?? null;

  const svgPath = useMemo(() => {
    if (!highlighted || highlighted.equityCurve.length < 2) return null;
    const pts = highlighted.equityCurve;
    const minEq = Math.min(...pts.map((p) => p.equityInr));
    const maxEq = Math.max(...pts.map((p) => p.equityInr));
    const span = Math.max(1, maxEq - minEq);
    const width = 640;
    const height = 140;
    const padY = 14;
    const coords = pts.map((p, idx) => {
      const x = (idx / Math.max(1, pts.length - 1)) * width;
      const y = height - padY - ((p.equityInr - minEq) / span) * (height - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      d: `M ${coords.join(' L ')}`,
      minEq,
      maxEq,
      positive: pts[pts.length - 1].equityInr >= pts[0].equityInr,
    };
  }, [highlighted]);

  const paperWinRate =
    paperTrading && paperTrading.tradesCount > 0
      ? (paperTrading.winsCount / paperTrading.tradesCount) * 100
      : 0;

  return (
    <div className="space-y-6">
      {/* Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 vision-glass rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('paper')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'paper'
                ? 'bg-white/[0.11] text-amber-300'
                : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
            }`}
          >
            Live-Market Paper Trading (Isolated)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('backtest')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'backtest'
                ? 'bg-white/[0.11] text-amber-300'
                : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
            }`}
          >
            Historical 15m Backtesting
          </button>
        </div>

        {activeTab === 'backtest' && (
          <button
            type="button"
            disabled={loadingStrategies}
            onClick={() => void refreshStrategies()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:bg-white/[0.045] whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStrategies ? 'animate-spin' : ''}`} />
            Re-Run 15m Backtests
          </button>
        )}
      </div>

      {activeTab === 'paper' ? (
        <div className="space-y-6">
          {/* Strict Isolation Notice */}
          <div className="p-4 vision-glass rounded-2xl flex items-start gap-3 text-xs text-[#9CA3AF]">
            <ShieldAlert className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-[#F3F4F6]">
                Strictly Isolated Virtual Sandbox:
              </span>{' '}
              Paper Trading evaluates live {getBrokerDisplayName(activeBroker)} 15m market candles
              and orderbook prices with simulated virtual capital only. It never touches real broker
              keys, never submits live orders, and never mixes with your real realized P&L ledger.
            </div>
          </div>

          {/* Paper Trading Controls & KPIs */}
          <section className="vision-glass rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
                  <FlaskConical className="w-4 h-4 text-amber-300" />
                  Virtual Paper Trading Engine
                </h3>
                <p className="text-xs text-[#9CA3AF] mt-0.5">
                  {paperTrading?.statusNote ||
                    'Enable virtual paper trading to test AI strategies on live market prices with zero real funds.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="paper-cap" className="text-xs text-[#9CA3AF] whitespace-nowrap">
                    Virtual ₹:
                  </label>
                  <input
                    id="paper-cap"
                    type="number"
                    min={100}
                    step={500}
                    value={virtualCapInput}
                    onChange={(e) => setVirtualCapInput(e.target.value)}
                    disabled={Boolean(paperTrading?.enabled)}
                    className="w-28 vision-input rounded-lg px-2.5 py-1.5 text-xs font-mono text-[#F3F4F6] tabular-nums disabled:opacity-50 focus:outline-none focus:border-amber-400/60"
                  />
                </div>

                <button
                  type="button"
                  disabled={updatingPaper}
                  onClick={() =>
                    void togglePaperTrading(
                      !paperTrading?.enabled,
                      Math.max(100, Number(virtualCapInput) || 10000)
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                    paperTrading?.enabled
                      ? 'border border-white/12 text-[#F3F4F6] hover:border-amber-400/60'
                      : 'bg-amber-400 text-[#0B0D10] hover:bg-amber-300'
                  }`}
                >
                  {paperTrading?.enabled ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      Stop Paper Trading
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      Start Paper Trading
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={updatingPaper}
                  onClick={() =>
                    void resetPaperTrading(Math.max(100, Number(virtualCapInput) || 10000))
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-white/12 text-[#9CA3AF] hover:text-[#F3F4F6] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Sandbox
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Virtual Capital / Cash</p>
                <p className="text-base font-semibold text-[#F3F4F6]">
                  {formatInr(paperTrading?.virtualCashInr ?? 10000)}
                </p>
                <p className="text-xs font-sans text-[#9CA3AF]">
                  Base: {formatInr(paperTrading?.virtualCapitalInr ?? 10000, 0)}
                </p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Virtual Net P&L</p>
                <p
                  className={`text-base font-semibold ${
                    (paperTrading?.realizedNetPnlInr ?? 0) >= 0
                      ? 'text-emerald-400'
                      : 'text-red-400'
                  }`}
                >
                  {formatSignedInr(paperTrading?.realizedNetPnlInr ?? 0)}
                </p>
                <p className="text-xs font-sans text-[#9CA3AF]">After simulated fees & tax</p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Paper Win Rate</p>
                <p className="text-base font-semibold text-[#F3F4F6]">
                  {paperWinRate.toFixed(1)}%
                </p>
                <p className="text-xs font-sans text-[#9CA3AF]">
                  {paperTrading?.winsCount ?? 0} / {paperTrading?.tradesCount ?? 0} virtual trade(s)
                </p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Paper Engine State</p>
                <p
                  className={`text-base font-semibold ${
                    paperTrading?.enabled ? 'text-emerald-400' : 'text-[#9CA3AF]'
                  }`}
                >
                  {paperTrading?.enabled ? 'ACTIVE' : 'STANDBY'}
                </p>
                <p className="text-xs font-sans text-[#9CA3AF]">
                  {paperTrading?.lastEvaluatedAt
                    ? `Checked ${new Date(paperTrading.lastEvaluatedAt).toLocaleTimeString('en-IN')}`
                    : 'Not running'}
                </p>
              </div>
            </div>
          </section>

          {/* Active Virtual Open Position */}
          {paperTrading?.openPosition && (
            <section className="vision-glass rounded-2xl overflow-hidden">
              <div className="px-6 py-3.5 border-b border-white/12">
                <h4 className="text-xs font-semibold text-amber-300">
                  Active Virtual Paper Position (Simulated)
                </h4>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums text-xs">
                <div className="p-4 space-y-1">
                  <p className="font-sans text-[#9CA3AF]">Pair & Qty</p>
                  <p className="font-semibold text-[#F3F4F6]">{paperTrading.openPosition.pair}</p>
                  <p className="text-[#9CA3AF]">
                    {formatCryptoQty(paperTrading.openPosition.quantity)}
                  </p>
                </div>
                <div className="p-4 space-y-1">
                  <p className="font-sans text-[#9CA3AF]">Entry / Live Price</p>
                  <p className="font-semibold text-[#F3F4F6]">
                    {formatInr(paperTrading.openPosition.entryPriceInr)}
                  </p>
                  <p className="text-amber-300">
                    Now {formatInr(paperTrading.openPosition.currentPriceInr)}
                  </p>
                </div>
                <div className="p-4 space-y-1">
                  <p className="font-sans text-[#9CA3AF]">Stop-Loss</p>
                  <p className="font-semibold text-red-400">
                    {formatInr(paperTrading.openPosition.stopLossInr)}
                  </p>
                </div>
                <div className="p-4 space-y-1">
                  <p className="font-sans text-[#9CA3AF]">Take-Profit</p>
                  <p className="font-semibold text-emerald-400">
                    {formatInr(paperTrading.openPosition.targetPriceInr)}
                  </p>
                </div>
                <div className="p-4 space-y-1">
                  <p className="font-sans text-[#9CA3AF]">Virtual Unrealized P&L</p>
                  <p
                    className={`font-semibold ${
                      paperTrading.openPosition.unrealizedPnlInr >= 0
                        ? 'text-emerald-400'
                        : 'text-red-400'
                    }`}
                  >
                    {formatSignedInr(paperTrading.openPosition.unrealizedPnlInr)}
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* Closed Virtual Paper Trades */}
          <section className="vision-glass rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/12">
              <h4 className="text-sm font-semibold text-[#F3F4F6]">
                Virtual Paper Trade History
              </h4>
            </div>
            {(paperTrading?.closedTrades?.length ?? 0) === 0 ? (
              <div className="p-6 text-xs text-[#9CA3AF]">
                No virtual paper trades completed yet. Start Paper Trading above to evaluate live
                setups risk-free.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                      <th className="py-2.5 px-4 font-medium">Closed At</th>
                      <th className="py-2.5 px-3 font-medium">Pair</th>
                      <th className="py-2.5 px-3 font-medium">Strategy</th>
                      <th className="py-2.5 px-3 font-medium text-right">Entry</th>
                      <th className="py-2.5 px-3 font-medium text-right">Exit</th>
                      <th className="py-2.5 px-3 font-medium">Exit Reason</th>
                      <th className="py-2.5 px-4 font-medium text-right">Virtual Net P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                    {paperTrading?.closedTrades.map((t) => (
                      <tr key={t.id} className="hover:bg-white/[0.045]">
                        <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                          {new Date(t.closedAt).toLocaleTimeString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-[#F3F4F6]">{t.pair}</td>
                        <td className="py-2.5 px-3 font-sans text-[#D1D5DB]">{t.strategy}</td>
                        <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                          {formatInr(t.entryPriceInr)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                          {formatInr(t.exitPriceInr)}
                        </td>
                        <td className="py-2.5 px-3 font-sans text-[#9CA3AF]">{t.exitReason}</td>
                        <td
                          className={`py-2.5 px-4 text-right font-semibold ${
                            t.netPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {formatSignedInr(t.netPnlInr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        <section className="vision-glass rounded-2xl overflow-hidden">
          {highlighted && svgPath && (
            <div className="p-6 border-b border-white/12 bg-white/[0.03] space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-[#F3F4F6]">
                    {highlighted.pair} · {highlighted.title}
                  </span>
                  <span className="text-[#9CA3AF] ml-2">
                    · Profit Factor {highlighted.profitFactor.toFixed(2)} · Win Rate{' '}
                    {highlighted.netWinRatePct.toFixed(1)}% · Max DD -{highlighted.maxDrawdownPct.toFixed(2)}%
                  </span>
                </div>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    highlighted.totalNetPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  Net Backtest: {formatSignedInr(highlighted.totalNetPnlInr)}
                </span>
              </div>

              <svg
                viewBox="0 0 640 140"
                className="w-full h-36 bg-black/35 rounded-lg border border-white/12"
                preserveAspectRatio="none"
                role="img"
                aria-label={`Historical equity curve for ${highlighted.pair} ${highlighted.title}`}
              >
                <path
                  d={svgPath.d}
                  fill="none"
                  stroke={svgPath.positive ? '#16A34A' : '#D4AF37'}
                  strokeWidth="2.2"
                />
              </svg>
            </div>
          )}

          {strategyRankings.length === 0 ? (
            <div className="p-6 text-xs text-[#9CA3AF]">
              Loading historical 15m candle backtest rankings...
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                    <th className="py-2.5 px-4 font-medium">Pair</th>
                    <th className="py-2.5 px-3 font-medium">Strategy</th>
                    <th className="py-2.5 px-3 font-medium text-right">Trades</th>
                    <th className="py-2.5 px-3 font-medium text-right">Win Rate</th>
                    <th className="py-2.5 px-3 font-medium text-right">Profit Factor</th>
                    <th className="py-2.5 px-3 font-medium text-right">Max Drawdown</th>
                    <th className="py-2.5 px-4 font-medium text-right">Backtest Net P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                  {strategyRankings.map((row, idx) => (
                    <tr
                      key={`${row.pair}_${row.archetype}`}
                      onClick={() => setSelectedIndex(idx)}
                      className={`cursor-pointer transition-colors ${
                        idx === selectedIndex ? 'bg-[#1A1F2B]' : 'hover:bg-white/[0.045]'
                      }`}
                    >
                      <td className="py-2.5 px-4 font-semibold text-[#F3F4F6]">{row.pair}</td>
                      <td className="py-2.5 px-3 font-sans text-[#D1D5DB]">{row.title}</td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">{row.tradesCount}</td>
                      <td className="py-2.5 px-3 text-right text-[#F3F4F6]">
                        {row.netWinRatePct.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-amber-300">
                        {row.profitFactor.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                        -{row.maxDrawdownPct.toFixed(2)}%
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-semibold ${
                          row.totalNetPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {formatSignedInr(row.totalNetPnlInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
