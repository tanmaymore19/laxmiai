import React, { useMemo, useState } from 'react';
import {
  Award,
  Ban,
  Brain,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useTradingWorkspace } from '../context/TradingWorkspaceContext';
import {
  LearnedPatternRecord,
  LearningSnapshotRecord,
  TradeReflectionRule,
} from '../types/trading';

function formatInrSigned(val: number): string {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return val >= 0 ? `+₹${abs}` : `-₹${abs}`;
}

function formatDuration(sec: number): string {
  if (sec <= 0) return '0s';
  if (sec < 60) return `${Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ${Math.round(sec % 60)}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function formatIstShort(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type PatternFilter = 'ALL' | 'WINNING' | 'TRAPS' | 'OBSERVING';

export function LearnedPatternsSection({ compact = false }: { compact?: boolean }) {
  const { patternMemory, trainingPatterns, runPatternTrainingNow } = useTradingWorkspace();
  const [filter, setFilter] = useState<PatternFilter>('ALL');

  const allPatterns = useMemo<LearnedPatternRecord[]>(() => {
    if (!patternMemory) return [];
    const byId = new Map<string, LearnedPatternRecord>();
    for (const p of [
      ...patternMemory.topWinningPatterns,
      ...patternMemory.avoidedLosingTraps,
      ...patternMemory.observingPatterns,
    ]) {
      byId.set(p.id, p);
    }
    return Array.from(byId.values()).sort(
      (a, b) =>
        Number(b.promotedToLive) - Number(a.promotedToLive) ||
        b.sampleCount - a.sampleCount ||
        Math.abs(b.confidenceDelta) - Math.abs(a.confidenceDelta)
    );
  }, [patternMemory]);

  const filteredPatterns = useMemo(() => {
    if (filter === 'WINNING') return allPatterns.filter((p) => p.category === 'WINNING');
    if (filter === 'TRAPS') return allPatterns.filter((p) => p.category === 'LOSING_TRAP');
    if (filter === 'OBSERVING') return allPatterns.filter((p) => !p.promotedToLive);
    return allPatterns;
  }, [allPatterns, filter]);

  const recentSnapshots: LearningSnapshotRecord[] = patternMemory?.recentSnapshots ?? [];
  const liveSignalMatches = (patternMemory?.liveSignalMatches ?? []).filter(
    (m) => m.match.matchType !== 'NEUTRAL'
  );

  const totalSnapshots = patternMemory?.totalSnapshotsLearned ?? 0;
  const completedLive = patternMemory?.completedLiveTradesCount ?? 0;
  const paperCount = patternMemory?.paperTradesCount ?? 0;
  const rejectedCount = patternMemory?.rejectedSetupsCount ?? 0;
  const minSamples = patternMemory?.minPromotionSamples ?? 10;
  const promotedWins = patternMemory?.promotedWinningCount ?? 0;
  const promotedTraps = patternMemory?.promotedTrapCount ?? 0;
  const observingCount = patternMemory?.observingPatternsCount ?? 0;
  const winningTotalCount = allPatterns.filter((p) => p.category === 'WINNING').length;
  const trapsTotalCount = allPatterns.filter((p) => p.category === 'LOSING_TRAP').length;
  const activePenaltyRules: TradeReflectionRule[] = patternMemory?.activePenaltyRules ?? [];
  const activeRewardLessons: TradeReflectionRule[] = patternMemory?.activeRewardLessons ?? [];
  const blockedByPenaltyCount = patternMemory?.blockedByPenaltyCount ?? 0;

  return (
    <section className="space-y-4">
      {/* Header + Action Bar */}
      <div className="vision-glass rounded-2xl border border-white/10 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-sky-400" />
              <h3 className="text-base font-semibold tracking-tight text-white">
                Learned Patterns & AI Memory
              </h3>
              <span className="text-[11px] font-medium text-sky-300">
                NVIDIA AI + Gemini · Additive Layer
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 max-w-3xl leading-relaxed">
              Continuously captures market context, indicator states, drawdown, and net P&L after every
              live trade, paper trade, and skipped setup. Live weights adjust only after a pattern
              reaches {minSamples}+ verified samples & backtest/paper confirmation — never overriding
              stop-loss, investment caps, or kill-switch guardrails.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {patternMemory?.lastTrainedAtMs && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 tabular-nums">
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                Trained {formatIstShort(patternMemory.lastTrainedAtMs)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void runPatternTrainingNow()}
              disabled={trainingPatterns}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/25 px-3.5 py-2 text-xs font-semibold text-sky-200 transition disabled:opacity-50"
            >
              {trainingPatterns ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {trainingPatterns ? 'Training Pattern Loop...' : 'Run Pattern Learning Now'}
            </button>
          </div>
        </div>

        {/* 4-Metric Hairline KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4 pt-4 border-t border-white/10">
          <div className="rounded-xl bg-white/[0.03] border border-white/8 px-3.5 py-3">
            <div className="text-[11px] text-slate-400 font-medium">Total Trades Learned From</div>
            <div className="text-xl font-semibold text-white tabular-nums mt-1">
              {totalSnapshots}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              {completedLive} live · {paperCount} paper · {rejectedCount} skipped
            </div>
          </div>

          <div className="rounded-xl bg-white/[0.03] border border-white/8 px-3.5 py-3">
            <div className="text-[11px] text-slate-400 font-medium">Promoted Winning Patterns</div>
            <div className="text-xl font-semibold text-emerald-400 tabular-nums mt-1">
              {promotedWins}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Active confidence & sizing boost
            </div>
          </div>

          <div className="rounded-xl bg-white/[0.03] border border-white/8 px-3.5 py-3">
            <div className="text-[11px] text-slate-400 font-medium">Penalty Rules & Traps</div>
            <div className="text-xl font-semibold text-rose-400 tabular-nums mt-1">
              {activePenaltyRules.length + promotedTraps}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              {blockedByPenaltyCount} repeat mistake{blockedByPenaltyCount === 1 ? '' : 's'} blocked · {observingCount} observing
            </div>
          </div>

          <div className="rounded-xl bg-white/[0.03] border border-white/8 px-3.5 py-3">
            <div className="text-[11px] text-slate-400 font-medium">Anti-Overfitting Gate</div>
            <div className="text-sm font-semibold text-sky-300 mt-1.5 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0 text-sky-400" />
              Min {minSamples} samples + verify
            </div>
            <div className="text-[11px] text-slate-400 mt-1 truncate">
              {patternMemory?.lastTrainedProvider || 'NVIDIA AI + Gemini'}
            </div>
          </div>
        </div>

        {/* Live Pattern Boost / Penalty Adjustment Strip */}
        {liveSignalMatches.length > 0 && (
          <div className="mt-4 pt-3.5 border-t border-white/10">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-2">
              Active Pattern Adjustments on Live Scanned Pairs
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
              {liveSignalMatches.slice(0, 6).map((m) => (
                <div key={m.pair} className="inline-flex items-center gap-1.5 tabular-nums">
                  <span className="font-semibold text-white">{m.pair}</span>
                  <span className="text-slate-600">·</span>
                  <span
                    className={
                      m.match.matchType === 'WINNING_BOOST'
                        ? 'text-emerald-400 font-medium'
                        : m.match.matchType === 'LOSING_TRAP'
                          ? 'text-rose-400 font-medium'
                          : 'text-amber-300 font-medium'
                    }
                  >
                    {m.match.tagLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Mandatory Pre-Trade Reward & Penalty Audit Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="vision-glass rounded-2xl border border-white/10 p-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <Ban className="w-4 h-4 text-rose-400" />
              <h4 className="text-sm font-semibold text-white">
                Active Penalty Rules ({activePenaltyRules.length})
              </h4>
            </div>
            <span className="text-[11px] font-mono text-rose-300 tabular-nums">
              {blockedByPenaltyCount} Blocked
            </span>
          </div>

          {activePenaltyRules.length === 0 ? (
            <p className="text-xs text-slate-400 py-5">
              No active loss penalty blocks recorded yet. After any losing trade or stop-loss hit,
              LaxmiAI diagnoses the mistake and enforces a hard pre-trade block automatically.
            </p>
          ) : (
            <div className="divide-y divide-white/8 mt-1">
              {activePenaltyRules.slice(0, compact ? 4 : 8).map((rule) => {
                const nowMs = Date.now();
                const remainingMin = Math.max(0, Math.ceil((rule.activeBlockUntilMs - nowMs) / 60_000));
                const isCooling = rule.activeBlockUntilMs > nowMs;
                return (
                  <div key={rule.id} className="py-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-mono font-semibold text-rose-300">
                          {rule.mistakeCategory.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {rule.pair} · {rule.direction} · {rule.marketRegime}
                        </span>
                      </div>
                      <span
                        className={`text-[11px] font-mono font-semibold tabular-nums ${
                          isCooling ? 'text-rose-400' : 'text-amber-300'
                        }`}
                      >
                        {isCooling ? `Hard Block ${remainingMin}m` : `Guard (${rule.occurrences}x)`}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">{rule.diagnosis}</p>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      Occurrences: {rule.occurrences} · Avg P&amp;L: {formatInrSigned(rule.avgNetPnlInr)} · Weight {rule.trustWeightDelta}%
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="vision-glass rounded-2xl border border-white/10 p-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
            <div className="flex items-center gap-2">
              <Award className="w-4 h-4 text-emerald-400" />
              <h4 className="text-sm font-semibold text-white">
                Proven Reward Lessons ({activeRewardLessons.length})
              </h4>
            </div>
            <span className="text-[11px] font-mono text-emerald-300">Trust Boost Active</span>
          </div>

          {activeRewardLessons.length === 0 ? (
            <p className="text-xs text-slate-400 py-5">
              Profitable live and paper trades automatically record verified Reward Lessons here to
              reinforce high-probability setups and regimes.
            </p>
          ) : (
            <div className="divide-y divide-white/8 mt-1">
              {activeRewardLessons.slice(0, compact ? 4 : 8).map((rule) => (
                <div key={rule.id} className="py-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-mono font-semibold text-emerald-300">
                        {rule.mistakeCategory.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {rule.pair} · {rule.direction} · {rule.marketRegime}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-emerald-400 tabular-nums">
                      +{Math.abs(rule.trustWeightDelta)}% trust
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{rule.diagnosis}</p>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    Wins: {rule.occurrences} · Avg P&amp;L: {formatInrSigned(rule.avgNetPnlInr)} · RSI {rule.rsiAtEntry.toFixed(0)} · Vol {rule.volumeRatioAtEntry.toFixed(1)}x
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filter Bar + Pattern Discovery Cards */}
      <div className="vision-glass rounded-2xl border border-white/10 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3.5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <h4 className="text-sm font-semibold text-white">
              Discovered Pattern Clusters ({filteredPatterns.length})
            </h4>
          </div>
          <div className="flex items-center gap-1 rounded-xl bg-white/[0.04] border border-white/10 p-1">
            {(
              [
                ['ALL', `All (${allPatterns.length})`],
                ['WINNING', `Winning (${winningTotalCount})`],
                ['TRAPS', `Losing Traps (${trapsTotalCount})`],
                ['OBSERVING', `Observing (${observingCount})`],
              ] as Array<[PatternFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                  filter === key
                    ? 'bg-sky-500/20 text-sky-200 border border-sky-400/25'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredPatterns.length === 0 ? (
          <div className="py-8 text-center">
            <Brain className="w-7 h-7 text-slate-600 mx-auto mb-2.5" />
            <p className="text-sm font-medium text-slate-300">
              {totalSnapshots === 0
                ? 'Memory initialized — awaiting completed live or paper trades'
                : 'No pattern clusters match this filter yet'}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Every completed trade, paper simulation, and skipped setup is automatically recorded
              and clustered here. Clusters stay in Observing mode until reaching {minSamples}+
              verified outcomes.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/8 mt-1">
            {filteredPatterns.slice(0, compact ? 8 : 20).map((pat) => {
              const isWin = pat.category === 'WINNING';
              const progressPct = Math.min(100, Math.round((pat.sampleCount / minSamples) * 100));
              return (
                <div
                  key={pat.id}
                  className="py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {isWin ? (
                        <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : (
                        <TrendingDown className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                      <span className="text-sm font-semibold text-white truncate">{pat.title}</span>
                      <span className="text-slate-600">·</span>
                      {pat.promotedToLive ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Live Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Observing ({pat.sampleCount}/{minSamples} samples)
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{pat.summary}</p>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500 mt-1.5 tabular-nums">
                      <span>{pat.marketType}</span>
                      <span>·</span>
                      <span>{pat.marketRegime}</span>
                      {pat.pairFilter !== 'ALL' && (
                        <>
                          <span>·</span>
                          <span className="text-slate-300">{pat.pairFilter}</span>
                        </>
                      )}
                      {pat.timeBucketIst !== 'ALL' && (
                        <>
                          <span>·</span>
                          <span>{pat.timeBucketIst}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>
                        {pat.liveTradesCount} live / {pat.paperTradesCount} paper
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 lg:gap-6 shrink-0 tabular-nums">
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Win Rate</div>
                      <div
                        className={`text-sm font-semibold ${
                          pat.winRatePct >= 55
                            ? 'text-emerald-400'
                            : pat.winRatePct <= 42
                              ? 'text-rose-400'
                              : 'text-slate-200'
                        }`}
                      >
                        {pat.winRatePct.toFixed(1)}%
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Avg Net P&L</div>
                      <div
                        className={`text-sm font-semibold ${
                          pat.avgNetPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatInrSigned(pat.avgNetPnlInr)}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Live Weight</div>
                      {pat.promotedToLive ? (
                        <div
                          className={`text-sm font-semibold ${
                            pat.confidenceDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {pat.confidenceDelta >= 0 ? '+' : ''}
                          {pat.confidenceDelta}% conf · {pat.sizeMultiplier.toFixed(2)}x size
                        </div>
                      ) : (
                        <div className="w-28 mt-1">
                          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-amber-400/75"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5 text-right">
                            0% weight until {minSamples}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Learning Snapshots Audit Table */}
      {!compact && (
        <div className="vision-glass rounded-2xl border border-white/10 p-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Recent Trade Experience Snapshots ({recentSnapshots.length})
              </h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Structured market context, indicator alignment, hold time, max drawdown & net P&L
                logged for self-training.
              </p>
            </div>
          </div>

          {recentSnapshots.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">
              No trade learning snapshots recorded yet. Complete live or paper trades to build AI
              pattern memory.
            </div>
          ) : (
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-left border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 pr-3 font-medium">Time (IST)</th>
                    <th className="py-2.5 px-3 font-medium">Pair & Source</th>
                    <th className="py-2.5 px-3 font-medium">Regime</th>
                    <th className="py-2.5 px-3 font-medium">Indicators</th>
                    <th className="py-2.5 px-3 font-medium text-right">Hold / DD</th>
                    <th className="py-2.5 px-3 font-medium text-right">Net P&L</th>
                    <th className="py-2.5 pl-3 font-medium">Exit / Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {recentSnapshots.slice(0, 15).map((snap) => (
                    <tr key={snap.id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-3 text-slate-400 whitespace-nowrap">
                        {formatIstShort(snap.recordedAtMs)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-semibold text-white">{snap.pair}</div>
                        <div className="text-[11px] text-slate-500">
                          {snap.marketType} ·{' '}
                          {snap.outcomeKind === 'COMPLETED_TRADE'
                            ? 'Live'
                            : snap.outcomeKind === 'PAPER_TRADE'
                              ? 'Paper'
                              : 'Skipped'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="text-slate-200">{snap.marketRegime}</div>
                        <div className="text-[11px] text-slate-500">{snap.timeBucketIst}</div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-300">
                        RSI {snap.rsi14.toFixed(0)} · Vol {snap.volumeRatio.toFixed(1)}x · Score{' '}
                        {snap.confluenceScore}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap text-slate-300">
                        {formatDuration(snap.holdDurationSec)} · -{snap.maxDrawdownPct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right whitespace-nowrap font-semibold ${
                          snap.outcomeKind === 'REJECTED_SETUP'
                            ? 'text-slate-500'
                            : snap.netPnlInr >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {snap.outcomeKind === 'REJECTED_SETUP'
                          ? 'Skipped'
                          : formatInrSigned(snap.netPnlInr)}
                      </td>
                      <td className="py-2.5 pl-3 text-slate-400 max-w-[260px] truncate">
                        {snap.exitReason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
