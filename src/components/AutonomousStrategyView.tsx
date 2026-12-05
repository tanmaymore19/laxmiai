import React, { useMemo, useState } from 'react';
import { BookOpen, RefreshCw } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import {
  ExecutionMode,
  STRATEGY_CATALOG,
  StrategyArchetype,
} from '../engine/riskEngine';
import {
  formatInr,
  formatSignedInr,
} from '../utils/format';
import { LearnedPatternsSection } from './LearnedPatternsSection';

type StrategyLifecycle = 'Active' | 'Paper Trading' | 'Backtesting' | 'Research' | 'Paused';

export function AutonomousStrategyView() {
  const {
    selectedBroker,
    executionMode,
    setExecutionMode,
    strategyRankings,
    loadingStrategies,
    refreshStrategies,
    autoPilot,
    paperTrading,
    refreshingPlaybook,
    playbookRefreshMessage,
    refreshStrategyPlaybook,
  } = useTradingWorkspace();

  const [categoryFilter, setCategoryFilter] = useState<
    'ALL' | 'MOST_USED_INSTITUTIONAL' | 'LAXMIAI_PROPRIETARY'
  >('ALL');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;

  const filteredRankings = useMemo(() => {
    if (categoryFilter === 'ALL') return strategyRankings;
    return strategyRankings.filter((r) => r.category === categoryFilter);
  }, [strategyRankings, categoryFilter]);

  const highlighted = filteredRankings[selectedIndex] ?? filteredRankings[0] ?? null;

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

  const catalogItems = Object.values(STRATEGY_CATALOG) as Array<
    (typeof STRATEGY_CATALOG)[StrategyArchetype]
  >;

  const strategyMetricsByArchetype = useMemo(() => {
    const map = new Map<
      StrategyArchetype,
      { avgWinRate: number; avgProfitFactor: number; totalTrades: number }
    >();
    for (const item of catalogItems) {
      const rows = strategyRankings.filter((r) => r.archetype === item.id);
      if (rows.length === 0) continue;
      const totalTrades = rows.reduce((s, r) => s + r.tradesCount, 0);
      const avgWinRate = rows.reduce((s, r) => s + r.netWinRatePct, 0) / rows.length;
      const avgProfitFactor = rows.reduce((s, r) => s + r.profitFactor, 0) / rows.length;
      map.set(item.id, { avgWinRate, avgProfitFactor, totalTrades });
    }
    return map;
  }, [catalogItems, strategyRankings]);

  const getStrategyLifecycle = (
    item: (typeof STRATEGY_CATALOG)[StrategyArchetype]
  ): StrategyLifecycle => {
    const allowedInMode =
      executionMode === 'AI_AUTO' ||
      executionMode === 'CAPITAL_SHIELD' ||
      (executionMode === 'INSTITUTIONAL_ONLY' && item.category === 'MOST_USED_INSTITUTIONAL') ||
      (executionMode === 'LAXMIAI_QUANT' && item.category === 'LAXMIAI_PROPRIETARY');

    if (!allowedInMode) return 'Paused';
    if (autoPilot?.running) return 'Active';
    if (paperTrading?.enabled) return 'Paper Trading';
    if (strategyMetricsByArchetype.has(item.id)) return 'Backtesting';
    return 'Research';
  };

  const statusColor = (status: StrategyLifecycle) => {
    if (status === 'Active') return 'text-emerald-400';
    if (status === 'Paper Trading' || status === 'Backtesting') return 'text-amber-300';
    if (status === 'Paused') return 'text-red-400';
    return 'text-[#9CA3AF]';
  };

  const playbook = autoPilot?.strategyPlaybook ?? null;

  return (
    <div className="space-y-6">
      {/* Section 0: Local Strategy Playbook Cache (Cache-First Trading Rules + 24h Winning-Trade Rebuild) */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-sm font-semibold text-[#F3F4F6]">
                Local Strategy Playbook Cache
              </h2>
              <span className="text-xs font-mono text-emerald-400 tabular-nums">
                v{playbook?.version ?? 1}
              </span>
              <span className="text-white/25" aria-hidden="true">
                &middot;
              </span>
              <span className="text-xs font-mono text-[#9CA3AF]">
                {playbook?.cacheSource === 'REBUILT_24H'
                  ? 'Rebuilt from 24h Wins'
                  : 'Cache-First Priority'}
              </span>
            </div>
            <p className="text-xs text-[#9CA3AF]">
              The backend trading loop reads this cached Playbook first (&lt;50ms, 0 tokens) before scanning markets or invoking compact AI confirmation.
            </p>
          </div>

          <button
            type="button"
            disabled={refreshingPlaybook}
            onClick={() => void refreshStrategyPlaybook()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingPlaybook ? 'animate-spin' : ''}`} />
            {refreshingPlaybook ? 'Rebuilding from 24h Wins...' : 'Refresh Playbook (24h Wins)'}
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-white/10">
          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Priority Coins (Cached)</p>
            <p className="text-sm font-mono font-semibold text-[#F3F4F6] truncate">
              {playbook?.preferredCoins && playbook.preferredCoins.length > 0
                ? playbook.preferredCoins.join(', ')
                : 'All Liquid Pairs'}
            </p>
            <p className="text-[11px] font-mono text-white/50 truncate">
              {playbook?.preferredStrategies && playbook.preferredStrategies.length > 0
                ? playbook.preferredStrategies[0]
                : 'Adaptive Multi-Strategy'}
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Entry Gate &amp; Volume</p>
            <p className="text-sm font-mono font-semibold text-emerald-400 tabular-nums">
              &ge;{playbook?.minEntryConfidence ?? 62}% &middot; Vol &ge;
              {(playbook?.minVolumeRatio ?? 0.88).toFixed(2)}x
            </p>
            <p className="text-[11px] font-mono text-white/50 tabular-nums">
              Optimal SL {playbook?.optimalStopLossPct ?? 1.2}%
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Calibrated RSI Windows</p>
            <p className="text-sm font-mono font-semibold text-[#F3F4F6] tabular-nums">
              L {playbook?.longRsiRange?.[0] ?? 44}&ndash;{playbook?.longRsiRange?.[1] ?? 73} &middot; S{' '}
              {playbook?.shortRsiRange?.[0] ?? 27}&ndash;{playbook?.shortRsiRange?.[1] ?? 56}
            </p>
            <p className="text-[11px] font-mono text-white/50 truncate">
              {playbook?.emaRule || 'LONG: EMA9 > EMA21 | SHORT: EMA9 < EMA21'}
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Last 24h Winning Data</p>
            <p className="text-sm font-mono font-semibold text-amber-300 tabular-nums">
              {playbook?.last24hWinCount != null
                ? `${playbook.last24hWinCount} win${playbook.last24hWinCount === 1 ? '' : 's'}`
                : `${playbook?.winningPatternsCount ?? 0} patterns`}
              {playbook?.last24hAvgWinInr && playbook.last24hAvgWinInr > 0
                ? ` · Avg +${formatInr(playbook.last24hAvgWinInr)}`
                : ''}
            </p>
            <p className="text-[11px] font-mono text-white/50 tabular-nums">
              {playbook?.compiledAtMs
                ? `Updated ${new Date(playbook.compiledAtMs).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })} IST`
                : 'Ready'}
            </p>
          </div>
        </div>

        {(playbookRefreshMessage || playbook?.summaryNote) && (
          <div className="px-6 py-2.5 border-t border-white/10 bg-white/[0.025] text-xs font-mono text-white/70">
            {playbookRefreshMessage ? (
              <span className="text-emerald-400">{playbookRefreshMessage}</span>
            ) : (
              <span>{playbook?.summaryNote}</span>
            )}
          </div>
        )}
      </section>

      {/* Section 1: Strategy Library with Lifecycle Status, Rules & Win-Rate */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="p-6 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-[#F3F4F6]">
                AI Strategy Library (Trend, Breakout, Mean Reversion, Momentum & Quant)
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-0.5">
                AI never guesses. Every strategy uses deterministic 15m formulas validated on live{' '}
                {getBrokerDisplayName(activeBroker)} candles net of fees, GST & TDS.
              </p>
            </div>

            <div className="inline-flex flex-wrap items-center gap-1 p-1 vision-input rounded-lg">
              {(
                [
                  { id: 'AI_AUTO', label: 'AI Auto Blend' },
                  { id: 'INSTITUTIONAL_ONLY', label: 'Institutional Only' },
                  { id: 'LAXMIAI_QUANT', label: 'LaxmiAI Quant' },
                  { id: 'CAPITAL_SHIELD', label: 'Capital Shield' },
                ] as { id: ExecutionMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setExecutionMode(m.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    executionMode === m.id
                      ? 'bg-white/[0.11] text-amber-300'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto border-t border-white/12 pt-4">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12">
                  <th className="py-2 pr-3 font-medium">Strategy</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 px-3 font-medium">Type</th>
                  <th className="py-2 px-3 font-medium text-right">Win Rate / PF</th>
                  <th className="py-2 pl-3 font-medium">Deterministic Entry Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {catalogItems.map((item) => {
                  const lifecycle = getStrategyLifecycle(item);
                  const stats = strategyMetricsByArchetype.get(item.id);
                  return (
                    <tr key={item.id} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 pr-3 font-semibold text-[#F3F4F6] whitespace-nowrap">
                        {item.title}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${statusColor(
                          lifecycle
                        )}`}
                      >
                        {lifecycle}
                      </td>
                      <td className="py-2.5 px-3 text-[#D1D5DB] whitespace-nowrap">
                        {item.category === 'LAXMIAI_PROPRIETARY'
                          ? 'LaxmiAI Quant'
                          : 'Institutional'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[#F3F4F6]">
                        {stats
                          ? `${stats.avgWinRate.toFixed(1)}% · PF ${stats.avgProfitFactor.toFixed(2)}`
                          : 'Evaluating'}
                      </td>
                      <td className="py-2.5 pl-3 text-[#9CA3AF]">{item.entryFormula}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Section 2: Live 15m Candle Backtest Rankings + Net Equity Curve */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Live 15m Strategy Performance Matrix ({getBrokerDisplayName(activeBroker)})
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Select any strategy row to inspect its net post-fee equity curve on real 15m candles.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 vision-input rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'MOST_USED_INSTITUTIONAL', label: 'Institutional' },
                  { id: 'LAXMIAI_PROPRIETARY', label: 'LaxmiAI Quant' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(tab.id);
                    setSelectedIndex(0);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    categoryFilter === tab.id
                      ? 'bg-white/[0.11] text-[#F3F4F6]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={loadingStrategies}
              onClick={() => void refreshStrategies()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:bg-white/[0.045] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStrategies ? 'animate-spin' : ''}`} />
              Re-Run Validation
            </button>
          </div>
        </div>

        {highlighted && svgPath && (
          <div className="p-6 border-b border-white/12 bg-white/[0.03] space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-[#F3F4F6]">
                  {highlighted.pair} · {highlighted.title}
                </span>
                <span className="text-[#9CA3AF] ml-2">
                  · Profit Factor {highlighted.profitFactor.toFixed(2)} · Win Rate{' '}
                  {highlighted.netWinRatePct.toFixed(1)}%
                </span>
              </div>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  highlighted.totalNetPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                Backtest Net: {formatSignedInr(highlighted.totalNetPnlInr)}
              </span>
            </div>

            <svg
              viewBox="0 0 640 140"
              className="w-full h-36 bg-black/35 rounded-lg border border-white/12"
              preserveAspectRatio="none"
              role="img"
              aria-label={`Net equity curve for ${highlighted.pair} ${highlighted.title}`}
            >
              <path
                d={svgPath.d}
                fill="none"
                stroke={svgPath.positive ? '#16A34A' : '#D4AF37'}
                strokeWidth="2.2"
              />
            </svg>

            <div className="flex items-center justify-between text-xs font-mono text-[#9CA3AF] tabular-nums">
              <span>Low Equity: {formatInr(svgPath.minEq, 0)}</span>
              <span>Peak Equity: {formatInr(svgPath.maxEq, 0)}</span>
            </div>
          </div>
        )}

        {loadingStrategies && filteredRankings.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            Running deterministic 15m candle backtests across {getBrokerDisplayName(activeBroker)}...
          </div>
        ) : filteredRankings.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No backtest rankings available for the selected filter yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Pair</th>
                  <th className="py-2.5 px-3 font-medium">Strategy</th>
                  <th className="py-2.5 px-3 font-medium text-right">Trades</th>
                  <th className="py-2.5 px-3 font-medium text-right">Net Win Rate</th>
                  <th className="py-2.5 px-3 font-medium text-right">Profit Factor</th>
                  <th className="py-2.5 px-3 font-medium text-right">Max Drawdown</th>
                  <th className="py-2.5 px-4 font-medium text-right">Net P&L (15m Window)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {filteredRankings.map((row, idx) => {
                  const selected = idx === selectedIndex;
                  return (
                    <tr
                      key={`${row.pair}_${row.archetype}`}
                      onClick={() => setSelectedIndex(idx)}
                      className={`cursor-pointer transition-colors ${
                        selected ? 'bg-[#1A1F2B]' : 'hover:bg-white/[0.045]'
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
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 3: Learned Patterns & Adaptive AI Memory */}
      <LearnedPatternsSection compact />
    </div>
  );
}
