import React, { useMemo } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Bot,
  Briefcase,
  CalendarClock,
  FlaskConical,
  History,
  Layers,
  MessageSquare,
  Newspaper,
} from 'lucide-react';
import { useTradingWorkspace } from '../context/TradingWorkspaceContext';
import { calculateNetTradeBreakdown } from '../engine/riskEngine';
import { FeatureModalId } from '../types/trading';
import { formatInr, formatSignedInr } from '../utils/format';

interface SquareFeatureModule {
  id: FeatureModalId;
  title: string;
  statusLabel: string;
  statusTone: 'emerald' | 'amber' | 'crimson' | 'neutral';
  metric: string;
  summary: string;
  icon: React.ComponentType<{ className?: string }>;
}

function getToneTextClass(tone: SquareFeatureModule['statusTone']): string {
  switch (tone) {
    case 'emerald':
      return 'text-emerald-400';
    case 'amber':
      return 'text-amber-400';
    case 'crimson':
      return 'text-red-400';
    default:
      return 'text-white/60';
  }
}

export function FeaturesGridPage() {
  const {
    setOpenModal,
    brokerConnected,
    inrWalletBalance,
    scheduledInvestments,
    autoPilot,
    totalLifetimeNetProfitInr,
    todayNetProfitInr,
    totalClosedTradesCount,
    overallWinRatePct,
    strategyRankings,
    paperTrading,
    marketIntelligence,
    systemHealth,
    chatMessages,
  } = useTradingWorkspace();

  const isRunning = Boolean(autoPilot?.running);
  const activePositionsList = useMemo(
    () =>
      autoPilot?.activePositions?.length
        ? autoPilot.activePositions
        : autoPilot?.activePosition
          ? [autoPilot.activePosition]
          : [],
    [autoPilot?.activePositions, autoPilot?.activePosition]
  );

  const liveUnrealizedPnlInr = useMemo(() => {
    if (activePositionsList.length === 0) return 0;
    return activePositionsList.reduce((acc, pos) => {
      const liveBid =
        autoPilot?.livePositionBidsInr?.[pos.pair] ??
        (pos.positionId === autoPilot?.activePosition?.positionId
          ? autoPilot?.livePositionBidInr
          : null) ??
        pos.entryPriceInr;
      const isCoinDcx = pos.broker === 'coindcx';
      const preview = calculateNetTradeBreakdown({
        quantity: pos.quantity,
        entryPriceInr: pos.entryPriceInr,
        exitPriceInr: liveBid,
        feePct: isCoinDcx ? 0.2 : 0.05,
        slippagePct: 0,
        tdsPct: isCoinDcx ? 1.0 : 0.0,
        gstPct: 18.0,
      });
      return acc + (preview.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr));
    }, 0);
  }, [
    activePositionsList,
    autoPilot?.activePosition?.positionId,
    autoPilot?.livePositionBidsInr,
    autoPilot?.livePositionBidInr,
  ]);

  const pendingSchedulesCount = useMemo(
    () => scheduledInvestments.filter((s) => s.status === 'PENDING').length,
    [scheduledInvestments]
  );

  const openPositionsCount = useMemo(() => {
    const aiPairs = new Set(activePositionsList.map((p) => p.pair.toUpperCase()));
    const extraBrokerPos = (autoPilot?.brokerOpenPositions ?? []).filter(
      (bp) => !aiPairs.has(bp.symbol.toUpperCase())
    ).length;
    return activePositionsList.length + extraBrokerPos;
  }, [activePositionsList, autoPilot?.brokerOpenPositions]);

  const modules: SquareFeatureModule[] = [
    {
      id: 'future_schedule',
      title: 'Future Trading Schedule',
      statusLabel: pendingSchedulesCount > 0 ? 'Scheduled · IST' : 'Idle',
      statusTone: pendingSchedulesCount > 0 ? 'amber' : 'neutral',
      metric:
        pendingSchedulesCount > 0 ? `${pendingSchedulesCount} Queued` : '0 Pending',
      summary: 'Schedule future runs by IST date, time, capital, target & broker.',
      icon: CalendarClock,
    },
    {
      id: 'ai_activity',
      title: 'AI Activity Center',
      statusLabel: isRunning ? autoPilot?.engineStatus || 'Live Scan' : 'Standby',
      statusTone: isRunning ? 'emerald' : 'amber',
      metric: `${autoPilot?.aiDecisionLog?.length ?? 0} Events`,
      summary:
        autoPilot?.agentPipelineStage ||
        'Live market scans, backtesting decisions & plain-language reasons.',
      icon: Bot,
    },
    {
      id: 'portfolio_positions',
      title: 'Portfolio & Active Trades',
      statusLabel: openPositionsCount > 0 ? `${openPositionsCount} Open` : brokerConnected ? 'Synced' : 'No Broker',
      statusTone:
        liveUnrealizedPnlInr > 0
          ? 'emerald'
          : liveUnrealizedPnlInr < 0
            ? 'crimson'
            : brokerConnected
              ? 'emerald'
              : 'neutral',
      metric:
        openPositionsCount > 0
          ? formatSignedInr(liveUnrealizedPnlInr)
          : brokerConnected
            ? formatInr(inrWalletBalance, 0)
            : 'Offline',
      summary: 'Live broker balance, active positions, SL/TP levels & Close All.',
      icon: Briefcase,
    },
    {
      id: 'trade_history',
      title: 'Trade History',
      statusLabel: `${overallWinRatePct.toFixed(0)}% Win Rate`,
      statusTone: overallWinRatePct >= 50 ? 'emerald' : totalClosedTradesCount > 0 ? 'amber' : 'neutral',
      metric: `${totalClosedTradesCount} Closed`,
      summary: 'Complete reconciled trade log with date, coin, broker & fee filters.',
      icon: History,
    },
    {
      id: 'strategy_library',
      title: 'Strategy Library',
      statusLabel: isRunning ? 'Auto-Selected' : 'Ready',
      statusTone: isRunning ? 'emerald' : 'amber',
      metric: `${Math.max(5, strategyRankings.length)} Engines`,
      summary: 'Trend, Breakout, Mean Reversion & LaxmiAI Quant strategies.',
      icon: Layers,
    },
    {
      id: 'backtest_paper',
      title: 'Backtesting & Paper Trading',
      statusLabel: paperTrading?.enabled ? 'Paper Active' : 'Sandbox Ready',
      statusTone: paperTrading?.enabled ? 'amber' : 'neutral',
      metric: paperTrading?.enabled
        ? formatSignedInr(paperTrading.realizedNetPnlInr)
        : 'Isolated',
      summary: 'Historical 15m candle backtests & zero-risk live paper sandbox.',
      icon: FlaskConical,
    },
    {
      id: 'market_intelligence',
      title: 'Research & Market Intel',
      statusLabel: marketIntelligence ? marketIntelligence.overallSentiment : 'Dual AI Ready',
      statusTone:
        marketIntelligence?.overallSentiment === 'Bullish'
          ? 'emerald'
          : marketIntelligence?.overallSentiment === 'Risk-Off'
            ? 'crimson'
            : 'amber',
      metric: marketIntelligence ? `${marketIntelligence.sentimentScore}/100` : 'RSI · MACD',
      summary: 'NVIDIA + Gemini crypto sentiment, VWAP, EMA & order book bias.',
      icon: Newspaper,
    },
    {
      id: 'analytics_reports',
      title: 'Analytics & Daily Reports',
      statusLabel: `Lifetime ${formatSignedInr(totalLifetimeNetProfitInr)}`,
      statusTone:
        todayNetProfitInr > 0 ? 'emerald' : todayNetProfitInr < 0 ? 'crimson' : 'neutral',
      metric: formatSignedInr(todayNetProfitInr),
      summary: 'Daily/Weekly/Monthly P&L, drawdown, AI risk factor & tax ledger.',
      icon: BarChart3,
    },
    {
      id: 'system_health',
      title: 'System Health & Reconcile',
      statusLabel:
        systemHealth?.dualAi?.routingLabel ||
        autoPilot?.dualAiRouting?.routingLabel ||
        systemHealth?.overallStatus ||
        (brokerConnected ? 'Operational' : 'Standby'),
      statusTone:
        systemHealth?.dualAi?.entriesPausedByAiOutage ||
        autoPilot?.dualAiRouting?.entriesPausedByAiOutage ||
        systemHealth?.overallStatus === 'Degraded'
          ? 'crimson'
          : (systemHealth?.dualAi?.routingMode || autoPilot?.dualAiRouting?.routingMode) ===
              'DUAL_AI_ACTIVE'
            ? 'emerald'
            : 'amber',
      metric:
        (systemHealth?.dualAi?.routingMode || autoPilot?.dualAiRouting?.routingMode) ===
        'DUAL_AI_ACTIVE'
          ? 'Dual-AI'
          : (systemHealth?.dualAi?.routingMode || autoPilot?.dualAiRouting?.routingMode) ===
              'BOTH_UNAVAILABLE'
            ? 'AI Paused'
            : systemHealth?.dualAi || autoPilot?.dualAiRouting
              ? 'Failover'
              : `${systemHealth?.services?.length ?? 6} Services`,
      summary: 'NVIDIA AI, Google Gemini quota failover, Broker API & reconciliation logs.',
      icon: Activity,
    },
    {
      id: 'ai_chat',
      title: 'AI Chat Assistant',
      statusLabel: 'Hindi · English',
      statusTone: 'amber',
      metric: `${Math.max(0, chatMessages.length - 1)} Q&A`,
      summary: 'Ask anything about your real balance, trades & AI risk decisions.',
      icon: MessageSquare,
    },
  ];

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
            Features & Autonomous Modules
          </h1>
          <p className="text-xs sm:text-sm text-white/55 mt-1">
            Select any module tile to open its live interactive window.
          </p>
        </div>
        <span className="text-xs font-mono text-white/50 tabular-nums whitespace-nowrap">
          10 Live Modules · 2×5 Grid
        </span>
      </div>

      {/* Strict 2-Column Square Grid (2 square boxes per row, 1:1 aspect ratio) */}
      <div className="grid grid-cols-2 gap-4 sm:gap-5">
        {modules.map((mod) => {
          const Icon = mod.icon;
          const toneClass = getToneTextClass(mod.statusTone);
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => setOpenModal(mod.id)}
              className="group aspect-square vision-glass vision-square-card rounded-2xl p-4 sm:p-6 flex flex-col justify-between text-left cursor-pointer overflow-hidden"
            >
              {/* Top Row: Icon Container + Live Status + Launch Arrow */}
              <div className="flex items-start justify-between gap-2 w-full">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-white/[0.06] border border-white/12 flex items-center justify-center shrink-0 group-hover:border-amber-400/50 transition-colors">
                  <Icon className="w-5 h-5 text-amber-300" />
                </div>

                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-[11px] sm:text-xs font-mono font-medium truncate ${toneClass}`}
                  >
                    {mod.statusLabel}
                  </span>
                  <ArrowUpRight className="w-4 h-4 text-white/35 group-hover:text-amber-300 transition-colors shrink-0" />
                </div>
              </div>

              {/* Center Metric */}
              <div className="my-auto py-2 min-w-0">
                <p
                  className={`text-lg sm:text-2xl font-mono font-semibold tracking-tight tabular-nums truncate ${
                    mod.statusTone === 'emerald'
                      ? 'text-emerald-400'
                      : mod.statusTone === 'crimson'
                        ? 'text-red-400'
                        : 'text-white'
                  }`}
                >
                  {mod.metric}
                </p>
              </div>

              {/* Bottom Title & Concise Summary */}
              <div className="space-y-1 min-w-0 w-full">
                <h2 className="text-sm sm:text-base font-semibold text-white leading-snug line-clamp-1">
                  {mod.title}
                </h2>
                <p className="text-[11px] sm:text-xs text-white/55 leading-relaxed line-clamp-2">
                  {mod.summary}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
