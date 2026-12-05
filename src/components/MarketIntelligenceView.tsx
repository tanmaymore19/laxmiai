import React, { useEffect } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Newspaper,
  RefreshCw,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { formatInr, formatSignedPct } from '../utils/format';

export function MarketIntelligenceView() {
  const {
    selectedBroker,
    autoPilot,
    marketIntelligence,
    loadingIntelligence,
    refreshMarketIntelligence,
  } = useTradingWorkspace();

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;

  useEffect(() => {
    if (!marketIntelligence) {
      void refreshMarketIntelligence(false);
    }
  }, [marketIntelligence, refreshMarketIntelligence]);

  const sentimentColor =
    marketIntelligence?.overallSentiment === 'Bullish'
      ? 'text-emerald-400'
      : marketIntelligence?.overallSentiment === 'Risk-Off'
        ? 'text-red-400'
        : 'text-amber-300';

  return (
    <div className="space-y-6">
      {/* Header & Market Sentiment Summary */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-300" />
              Live Crypto Research & Market Intelligence ({getBrokerDisplayName(activeBroker)})
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Real-time multi-indicator technical scan (RSI, MACD, EMA 9/21/50, VWAP, ATR, Volume,
              Order Book) paired with AI market sentiment briefings.
            </p>
          </div>
          <button
            type="button"
            disabled={loadingIntelligence}
            onClick={() => void refreshMarketIntelligence(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:border-amber-400/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingIntelligence ? 'animate-spin' : ''}`} />
            {loadingIntelligence ? 'Refreshing...' : 'Refresh Research'}
          </button>
        </div>

        {!marketIntelligence ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            Running live 15m candle & orderbook technical analysis across {getBrokerDisplayName(activeBroker)}...
          </div>
        ) : (
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-b border-white/12 pb-4">
              <div className="space-y-1">
                <p className="text-xs text-[#9CA3AF]">Overall Market Sentiment</p>
                <p className={`text-lg font-semibold ${sentimentColor}`}>
                  {marketIntelligence.overallSentiment}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-[#9CA3AF]">Sentiment Strength Score</p>
                <p className="text-lg font-mono font-semibold text-[#F3F4F6] tabular-nums">
                  {marketIntelligence.sentimentScore} / 100
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-[#9CA3AF]">Last Intelligence Refresh</p>
                <p className="text-sm font-mono text-[#D1D5DB] tabular-nums">
                  {new Date(marketIntelligence.updatedAt).toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    day: '2-digit',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}{' '}
                  IST
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <p className="text-xs font-medium text-amber-300">AI Market Intelligence Summary</p>
              <p className="text-xs text-[#D1D5DB] leading-relaxed whitespace-pre-wrap">
                {marketIntelligence.aiSummary}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Live Internet Strategy & Noise-Filter Research (Gemini Web Search / NVIDIA Failover) */}
      {marketIntelligence?.liveInternetResearch && (
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
                <Globe className="w-4 h-4 text-sky-400" />
                Live Internet Strategy &amp; Macro Research
              </h3>
              <p className="text-xs text-[#9CA3AF] mt-0.5">
                {marketIntelligence.liveInternetResearch.providerLabel} · Adopts verified
                high-probability setups and explicitly discards noisy retail traps.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono">
              <span
                className={
                  marketIntelligence.liveInternetResearch.macroBias === 'BULLISH'
                    ? 'text-emerald-400 font-semibold'
                    : marketIntelligence.liveInternetResearch.macroBias === 'BEARISH' ||
                        marketIntelligence.liveInternetResearch.macroBias === 'DEFENSIVE'
                      ? 'text-rose-400 font-semibold'
                      : 'text-amber-300 font-semibold'
                }
              >
                Macro Bias: {marketIntelligence.liveInternetResearch.macroBias}
              </span>
              <span className="text-[#9CA3AF] tabular-nums">
                {new Date(marketIntelligence.liveInternetResearch.updatedAt).toLocaleTimeString(
                  'en-IN',
                  {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                  }
                )}{' '}
                IST
              </span>
            </div>
          </div>

          <div className="p-6 space-y-5">
            <p className="text-xs text-[#D1D5DB] leading-relaxed">
              {marketIntelligence.liveInternetResearch.marketSummary}
            </p>

            {marketIntelligence.liveInternetResearch.keyCatalysts.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                  Live Macro Catalysts
                </p>
                <ul className="space-y-1 text-xs text-[#D1D5DB]">
                  {marketIntelligence.liveInternetResearch.keyCatalysts.map((cat, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="text-amber-300 mt-0.5">•</span>
                      <span>{cat}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Adopted High-Win Strategies */}
              <div className="rounded-xl bg-emerald-500/[0.04] border border-emerald-400/20 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <h4 className="text-xs font-semibold text-emerald-300 uppercase tracking-wider">
                    Adopted High-Win Strategies
                  </h4>
                </div>
                {marketIntelligence.liveInternetResearch.adoptedStrategies.length === 0 ? (
                  <p className="text-xs text-[#9CA3AF]">Awaiting strategy synthesis...</p>
                ) : (
                  <div className="space-y-3 divide-y divide-white/8">
                    {marketIntelligence.liveInternetResearch.adoptedStrategies.map((stItem, idx) => (
                      <div key={idx} className={idx > 0 ? 'pt-3 space-y-1' : 'space-y-1'}>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-white">{stItem.name}</span>
                          <span className="font-mono text-[11px] text-emerald-400">
                            {stItem.directionBias} · {stItem.expectedWinRate}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#9CA3AF]">
                          Regime: <span className="text-[#D1D5DB]">{stItem.regimeFit}</span>
                        </p>
                        <p className="text-xs text-[#D1D5DB] leading-relaxed">
                          {stItem.confirmationRules}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Discarded Noisy / Low-Win Setups */}
              <div className="rounded-xl bg-rose-500/[0.04] border border-rose-400/20 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <h4 className="text-xs font-semibold text-rose-300 uppercase tracking-wider">
                    Discarded Noisy / Low-Win Setups
                  </h4>
                </div>
                {marketIntelligence.liveInternetResearch.discardedNoise.length === 0 ? (
                  <p className="text-xs text-[#9CA3AF]">No noisy setups flagged yet.</p>
                ) : (
                  <div className="space-y-3 divide-y divide-white/8">
                    {marketIntelligence.liveInternetResearch.discardedNoise.map((noise, idx) => (
                      <div key={idx} className={idx > 0 ? 'pt-3 space-y-1' : 'space-y-1'}>
                        <span className="text-xs font-semibold text-rose-200 block">
                          {noise.name}
                        </span>
                        <p className="text-xs text-[#9CA3AF] leading-relaxed">
                          {noise.reasonDiscarded}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {marketIntelligence.liveInternetResearch.sources.length > 0 && (
              <div className="pt-3 border-t border-white/10 space-y-2">
                <p className="text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                  Verified Web Search Citations
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {marketIntelligence.liveInternetResearch.sources
                    .filter((src) => /^https?:\/\//i.test(src.uri))
                    .map((src, idx) => (
                      <a
                        key={idx}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-sky-300 hover:text-sky-200 underline underline-offset-2"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[260px]">{src.title}</span>
                      </a>
                    ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Live Crypto Market Briefings & News Signals */}
      {marketIntelligence && marketIntelligence.headlines.length > 0 && (
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12">
            <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
              <Newspaper className="w-4 h-4 text-amber-300" />
              Live Market Intelligence Briefings & Catalysts
            </h3>
          </div>
          <div className="divide-y divide-white/10">
            {marketIntelligence.headlines.map((item) => (
              <div key={item.id} className="px-6 py-4 space-y-1.5 hover:bg-white/[0.045]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#F3F4F6]">{item.title}</span>
                  <div className="flex items-center gap-3 font-mono text-[11px] shrink-0">
                    <span
                      className={
                        item.sentiment === 'Bullish'
                          ? 'text-emerald-400'
                          : item.sentiment === 'Cautious'
                            ? 'text-red-400'
                            : 'text-amber-300'
                      }
                    >
                      {item.sentiment}
                    </span>
                    <span className="text-[#9CA3AF]">Impact: {item.impact}</span>
                    <span className="text-[#9CA3AF] tabular-nums">
                      {new Date(item.timestamp).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      IST
                    </span>
                  </div>
                </div>
                <p className="text-xs text-[#9CA3AF] leading-relaxed">{item.summary}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Multi-Indicator Technical Breakdown Table */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Multi-Indicator Technical Matrix (15m Candles & Order Book)
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Live RSI(14), MACD Histogram, EMA(9/21/50), VWAP, ATR%, Volume Ratio, Spread %, and
            Order Book pressure.
          </p>
        </div>

        {!marketIntelligence || marketIntelligence.assets.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            Loading technical indicators from live exchange candles...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Asset</th>
                  <th className="py-2.5 px-3 font-medium text-right">Price (₹)</th>
                  <th className="py-2.5 px-3 font-medium text-right">24h %</th>
                  <th className="py-2.5 px-3 font-medium text-right">RSI(14)</th>
                  <th className="py-2.5 px-3 font-medium text-right">MACD Hist</th>
                  <th className="py-2.5 px-3 font-medium text-right">EMA 9/21/50</th>
                  <th className="py-2.5 px-3 font-medium text-right">VWAP</th>
                  <th className="py-2.5 px-3 font-medium text-right">Vol / Spread</th>
                  <th className="py-2.5 px-3 font-medium">Order Book</th>
                  <th className="py-2.5 px-4 font-medium text-right">Trend / Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {marketIntelligence.assets.map((a) => (
                  <tr key={a.pair} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span className="font-semibold text-[#F3F4F6]">{a.pair}</span>
                      <span className="font-sans text-[#9CA3AF] ml-1.5 text-[11px]">{a.name}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-[#F3F4F6]">
                      {formatInr(a.lastPriceInr)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        a.change24hPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {formatSignedPct(a.change24hPct)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        a.rsi14 >= 70
                          ? 'text-red-400'
                          : a.rsi14 <= 35
                            ? 'text-emerald-400'
                            : 'text-[#D1D5DB]'
                      }`}
                    >
                      {a.rsi14.toFixed(1)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        a.macdHist >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {a.macdHist >= 0 ? '+' : ''}
                      {a.macdHist.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF] whitespace-nowrap">
                      {a.ema9 > a.ema21 && a.ema21 > a.ema50
                        ? 'Bull Stack'
                        : a.ema9 < a.ema21 && a.ema21 < a.ema50
                          ? 'Bear Stack'
                          : 'Mixed'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        a.lastPriceInr >= a.vwap ? 'text-emerald-400' : 'text-[#9CA3AF]'
                      }`}
                    >
                      {formatInr(a.vwap, 0)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF] whitespace-nowrap">
                      {a.volumeRatio.toFixed(2)}x · {a.spreadPct.toFixed(2)}%
                    </td>
                    <td
                      className={`py-2.5 px-3 font-sans whitespace-nowrap ${
                        a.orderBookBias === 'Buy Pressure'
                          ? 'text-emerald-400'
                          : a.orderBookBias === 'Sell Pressure'
                            ? 'text-red-400'
                            : 'text-[#9CA3AF]'
                      }`}
                    >
                      {a.orderBookBias}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          a.trendLabel === 'Bullish'
                            ? 'text-emerald-400'
                            : a.trendLabel === 'Bearish'
                              ? 'text-red-400'
                              : 'text-amber-300'
                        }`}
                      >
                        {a.trendLabel} ({a.confluenceScore})
                      </span>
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
