import React from 'react';
import { RefreshCw } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { STRATEGY_CATALOG } from '../engine/riskEngine';
import {
  formatInr,
  formatSignedPct,
} from '../utils/format';

export function AutonomousAiView() {
  const {
    selectedBroker,
    tickers,
    loadingTickers,
    loadingStrategies,
    refreshStrategies,
    autoPilot,
  } = useTradingWorkspace();

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const signals = autoPilot?.liveQuantSignals ?? [];
  const minConfluence = autoPilot?.aiRiskProfile?.minConfluenceRequired ?? 62;
  const logs = autoPilot?.aiDecisionLog ?? [];
  const btcTrend = autoPilot?.btcMacroTrend ?? 'NEUTRAL';
  const routing = autoPilot?.dualAiRouting;

  const stageColor = (stage?: string) => {
    if (stage === 'EXECUTION') return 'text-emerald-400';
    if (stage === 'RISK' || stage === 'EXIT') return 'text-red-400';
    return 'text-amber-300';
  };

  return (
    <div className="space-y-6">
      {/* Live AI Engine Pipeline Status Strip */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10">
          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Live Engine &amp; Default Mode</p>
            <p className="text-sm font-mono font-semibold text-amber-300">
              {autoPilot?.engineStatus ?? 'Stopped'} · Default: WAIT
            </p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Current Autonomous Agent Stage</p>
            <p className="text-sm font-medium text-[#F3F4F6] truncate">
              {autoPilot?.agentPipelineStage || 'Standby — Awaiting Start Trading'}
            </p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">BTC Macro &amp; Strict Gate</p>
            <p className="text-sm font-mono tabular-nums">
              <span
                className={
                  btcTrend === 'BULLISH'
                    ? 'text-emerald-400 font-semibold'
                    : btcTrend === 'BEARISH'
                      ? 'text-rose-400 font-semibold'
                      : 'text-amber-300 font-semibold'
                }
              >
                BTC {btcTrend}
              </span>
              <span className="text-[#9CA3AF]"> · Min ≥{minConfluence}/100</span>
            </p>
          </div>
          <div className="p-4 space-y-1">
            <p className="text-xs text-[#9CA3AF]">Dual-AI Failover Router</p>
            <p
              className={`text-sm font-mono font-semibold truncate ${
                routing?.routingMode === 'DUAL_AI_ACTIVE'
                  ? 'text-emerald-400'
                  : routing?.routingMode === 'BOTH_UNAVAILABLE'
                    ? 'text-rose-400'
                    : 'text-amber-300'
              }`}
            >
              {routing?.routingLabel || 'Dual-AI Ready'}
            </p>
          </div>
        </div>
        {autoPilot?.statusLabel && (
          <div className="px-5 py-2.5 border-t border-white/10 bg-white/[0.03] flex flex-wrap items-center justify-between gap-2.5">
            <p className="text-xs text-[#E5E7EB] leading-relaxed">
              <span className="text-[#9CA3AF] font-medium mr-1.5">Live Reason:</span>
              {autoPilot.statusLabel}
            </p>
            {autoPilot.armedTelemetry && (
              <div className="flex items-center gap-2 text-[11px] font-mono text-[#9CA3AF] tabular-nums shrink-0">
                <span className="text-emerald-400">
                  Playbook v{autoPilot.strategyPlaybook?.version ?? 1} → Fast AI Gate (≤150 tok)
                </span>
                <span>·</span>
                <span>AI-Approved Buffer: {autoPilot.armedTelemetry.armedCount}</span>
                <span>·</span>
                <span
                  className={
                    autoPilot.armedTelemetry.streamConnected
                      ? 'text-emerald-400'
                      : 'text-[#9CA3AF]'
                  }
                >
                  {autoPilot.armedTelemetry.streamMode === 'WEBSOCKET_LIVE'
                    ? 'WebSocket Live'
                    : autoPilot.armedTelemetry.streamMode === 'FAST_POLL_LIVE'
                      ? 'Live Ticker'
                      : 'Standby'}
                </span>
                {autoPilot.armedTelemetry.lastTriggerDispatchMs != null && (
                  <>
                    <span>·</span>
                    <span className="text-emerald-400">
                      Trigger Dispatch {autoPilot.armedTelemetry.lastTriggerDispatchMs}ms
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 1: Chronological AI Activity Feed (Real-Time Plain-Language Feed First) */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Live AI Activity Center & Decision Audit Feed
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Real-time log of every coin scan, technical analysis check, backtest gate, rejected
            trade, and executed order with plain-language reasons.
          </p>
        </div>

        {logs.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No autonomous scan cycles logged in this session yet. Click Start Trading on the Home
            page to activate live AI evaluations.
          </div>
        ) : (
          <div className="divide-y divide-white/10 text-xs max-h-96 overflow-y-auto">
            {logs.map((entry) => {
              const inferredDir =
                entry.direction ||
                (entry.decision.includes('SHORT')
                  ? 'SHORT'
                  : entry.decision.includes('BUY') || entry.decision.includes('LONG')
                    ? 'LONG'
                    : undefined);
              return (
              <div
                key={entry.id}
                className="px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-white/[0.045]"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {entry.stage && (
                      <span className={`font-mono font-semibold ${stageColor(entry.stage)}`}>
                        [{entry.stage}]
                      </span>
                    )}
                    {inferredDir && (
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold tracking-wide border ${
                          inferredDir === 'SHORT'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                        }`}
                      >
                        {inferredDir === 'SHORT' ? 'SELL / SHORT' : 'BUY / LONG'}
                      </span>
                    )}
                    <span
                      className={`font-mono font-semibold ${
                        entry.decision.includes('BUY') ||
                        entry.decision.includes('PROFIT') ||
                        entry.decision.includes('REWARD')
                          ? 'text-emerald-400'
                          : entry.decision.includes('SHORT') ||
                              entry.decision.includes('STOP') ||
                              entry.decision.includes('REJECT') ||
                              entry.decision.includes('TRAP') ||
                              entry.decision.includes('PENALTY') ||
                              entry.decision.includes('BLOCKED') ||
                              entry.decision.includes('PAUSED')
                            ? 'text-rose-400'
                            : 'text-amber-300'
                      }`}
                    >
                      {entry.decision}
                    </span>
                    <span className="text-[#9CA3AF]">·</span>
                    <span className="font-mono font-semibold text-[#F3F4F6]">{entry.pair}</span>
                    <span className="text-[#9CA3AF]">·</span>
                    <span className="text-[#D1D5DB]">{entry.strategy}</span>
                    <span className="text-[#9CA3AF]">·</span>
                    <span className="font-mono text-[#9CA3AF] tabular-nums">
                      Score {entry.confluenceScore}/100
                    </span>
                    {entry.triggerDispatchMs != null && (
                      <>
                        <span className="text-[#9CA3AF]">·</span>
                        <span className="font-mono text-emerald-400 tabular-nums">
                          Trigger {entry.triggerDispatchMs}ms
                          {entry.executionLatencyMs != null
                            ? ` / Fill ${entry.executionLatencyMs}ms`
                            : ''}
                        </span>
                      </>
                    )}
                    {entry.patternMatchTag && (
                      <>
                        <span className="text-[#9CA3AF]">·</span>
                        <span
                          className={`font-mono font-medium ${
                            (entry.patternConfidenceDelta ?? 0) > 0
                              ? 'text-emerald-400'
                              : (entry.patternConfidenceDelta ?? 0) < 0
                                ? 'text-rose-400'
                                : 'text-sky-300'
                          }`}
                        >
                          {entry.patternMatchTag}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="text-[#9CA3AF]">{entry.reason}</p>
                </div>
                <span className="font-mono text-[#9CA3AF] whitespace-nowrap shrink-0 tabular-nums">
                  {new Date(entry.timestamp).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}{' '}
                  IST
                </span>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Zero-Guesswork 15m Quantitative Signal Scanner */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F3F4F6]">
              Zero-Guesswork 15m Quantitative Signal Scanner ({getBrokerDisplayName(activeBroker)})
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Orders only fire when live 15m candles satisfy deterministic institutional strategy
              rules and score ≥ {minConfluence}/100 with verified R:R ≥ 1.35.
            </p>
          </div>

          <button
            type="button"
            disabled={loadingStrategies}
            onClick={() => void refreshStrategies()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:bg-white/[0.045] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStrategies ? 'animate-spin' : ''}`} />
            Rescan 15m Indicators
          </button>
        </div>

        {signals.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            Calculating live 15m VWAP, EMA(9/21/50), RSI(14), MACD & ATR indicators from{' '}
            {getBrokerDisplayName(activeBroker)} candles...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Pair</th>
                  <th className="py-2.5 px-3 font-medium">AI Bias</th>
                  <th className="py-2.5 px-3 font-medium text-right">15m Close</th>
                  <th className="py-2.5 px-3 font-medium text-right">Session VWAP</th>
                  <th className="py-2.5 px-3 font-medium text-right">EMA 9 / 21</th>
                  <th className="py-2.5 px-3 font-medium text-right">RSI(14)</th>
                  <th className="py-2.5 px-3 font-medium text-right">Quant Score</th>
                  <th className="py-2.5 px-4 font-medium">Qualification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {signals.map((sig) => {
                  const passesGate = sig.signalReady && sig.confluenceScore >= minConfluence;
                  const stratMeta = STRATEGY_CATALOG[sig.recommendedStrategy];
                  const bias = sig.signalBias ?? (sig.ema9Inr >= sig.ema21Inr ? 'LONG' : 'NEUTRAL');
                  return (
                    <tr key={sig.pair} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 px-4 font-semibold text-[#F3F4F6] whitespace-nowrap">
                        {sig.pair}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {bias === 'SHORT' ? (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-rose-500/15 text-rose-300 border-rose-400/30">
                            SELL / SHORT
                          </span>
                        ) : bias === 'LONG' ? (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-emerald-500/15 text-emerald-300 border-emerald-400/30">
                            BUY / LONG
                          </span>
                        ) : (
                          <span className="text-[11px] font-sans text-[#9CA3AF]">WAIT</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#F3F4F6]">
                        {formatInr(sig.lastCloseInr)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right ${
                          sig.lastCloseInr >= sig.vwapInr ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatInr(sig.vwapInr)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right ${
                          sig.ema9Inr > sig.ema21Inr
                            ? 'text-emerald-400'
                            : sig.ema9Inr < sig.ema21Inr
                              ? 'text-rose-400'
                              : 'text-[#9CA3AF]'
                        }`}
                      >
                        {sig.ema9Inr > sig.ema21Inr
                          ? 'Bullish (9>21)'
                          : sig.ema9Inr < sig.ema21Inr
                            ? 'Bearish (9<21)'
                            : 'Flat'}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                        {sig.rsi14.toFixed(1)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold ${
                          passesGate
                            ? bias === 'SHORT'
                              ? 'text-rose-400'
                              : 'text-emerald-400'
                            : sig.confluenceScore >= 60
                              ? 'text-amber-300'
                              : 'text-[#9CA3AF]'
                        }`}
                      >
                        {sig.confluenceScore}/100
                        {sig.confirmationChecks ? (
                          <span className="text-[10px] text-[#9CA3AF] ml-1.5 font-normal">
                            ({sig.confirmationChecks.passedCount}/6)
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-4 font-sans">
                        {passesGate ? (
                          <span
                            className={`font-medium ${
                              bias === 'SHORT' ? 'text-rose-300' : 'text-emerald-400'
                            }`}
                          >
                            {bias === 'SHORT' ? 'Short Qualified' : 'Long Qualified'} ·{' '}
                            {stratMeta.shortLabel}
                          </span>
                        ) : sig.chopDetected ? (
                          <span className="text-amber-300/90">
                            WAIT · Sideways / Chop Detected
                          </span>
                        ) : (
                          <span className="text-[#9CA3AF]">
                            WAIT (Needs ≥{minConfluence}/100)
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 3: Live Broker Orderbook Tickers */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Live {getBrokerDisplayName(activeBroker)} Orderbook Feed
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Real-time bid, ask, 24h range, and volume directly from exchange public endpoints.
          </p>
        </div>

        {loadingTickers && tickers.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">Loading live exchange tickers...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Asset</th>
                  <th className="py-2.5 px-3 font-medium text-right">Last Price (₹)</th>
                  <th className="py-2.5 px-3 font-medium text-right">Best Bid</th>
                  <th className="py-2.5 px-3 font-medium text-right">Best Ask</th>
                  <th className="py-2.5 px-3 font-medium text-right">24h Change</th>
                  <th className="py-2.5 px-4 font-medium text-right">24h High / Low</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {tickers.map((t) => (
                  <tr key={t.pair} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4">
                      <span className="font-semibold text-[#F3F4F6]">{t.pair}</span>
                      <span className="font-sans text-[#9CA3AF] ml-2">· {t.name}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#F3F4F6]">
                      {formatInr(t.lastPriceInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatInr(t.bidInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatInr(t.askInr)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        t.change24hPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {formatSignedPct(t.change24hPct)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-[#9CA3AF]">
                      {formatInr(t.high24hInr, 0)} / {formatInr(t.low24hInr, 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
