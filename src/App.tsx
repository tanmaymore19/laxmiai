/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Activity,
  ExternalLink,
  KeyRound,
  LogOut,
  MessageSquare,
} from 'lucide-react';
import { AiChatAssistantView } from './components/AiChatAssistantView';
import { AutonomousAiView } from './components/AutonomousAiView';
import { AutonomousStrategyView } from './components/AutonomousStrategyView';
import { BacktestPaperView } from './components/BacktestPaperView';
import { BrokerConnectPanel } from './components/BrokerConnectPanel';
import { DailyReportView } from './components/DailyReportView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FeatureModal } from './components/FeatureModal';
import { FeaturesGridPage } from './components/FeaturesGridPage';
import { FutureScheduleModalView } from './components/FutureScheduleModalView';
import { HomeQuickStart } from './components/HomeQuickStart';
import { MarketIntelligenceView } from './components/MarketIntelligenceView';
import { RealPositionsView } from './components/RealPositionsView';
import { SystemHealthView } from './components/SystemHealthView';
import { TradeHistoryView } from './components/TradeHistoryView';
import {
  getBrokerDisplayName,
  TradingWorkspaceProvider,
  useTradingWorkspace,
} from './context/TradingWorkspaceContext';
import { FeatureModalId } from './types/trading';
import { formatInr } from './utils/format';

const MODAL_META: Record<FeatureModalId, { title: string; subtitle: string; maxWidth?: string }> = {
  broker: {
    title: 'Add Broker & Persistent API Vault',
    subtitle: 'Static outbound IP whitelist, CoinDCX & Delta Exchange keys, live diagnostics & Delete Key.',
  },
  future_schedule: {
    title: 'Future Trading Schedule',
    subtitle: 'Queue autonomous sessions by Date & Time (Asia/Kolkata IST) with pre-flight checks.',
  },
  ai_activity: {
    title: 'AI Activity Center',
    subtitle: 'Live agent scan feed, 15m quantitative indicators, and plain-language audit logs.',
  },
  portfolio_positions: {
    title: 'Portfolio & Active Trades',
    subtitle: 'Real broker wallet balance, active open positions, SL/TP levels, and Close All control.',
  },
  trade_history: {
    title: 'Trade History',
    subtitle: 'Complete reconciled closed trade ledger with filters by date, coin, broker, and outcome.',
  },
  strategy_library: {
    title: 'Strategy Library',
    subtitle: 'Deterministic institutional & LaxmiAI Quant strategies with live lifecycle status.',
  },
  backtest_paper: {
    title: 'Backtesting & Paper Trading',
    subtitle: 'Historical 15m candle backtests & strictly isolated live-market paper trading sandbox.',
  },
  market_intelligence: {
    title: 'Research & Market Intelligence',
    subtitle: 'Dual AI (NVIDIA Nemotron + Google Gemini) crypto sentiment, RSI, MACD, EMA, VWAP & Order Book.',
  },
  analytics_reports: {
    title: 'Analytics, Daily Reports, Risk & Tax Ledger',
    subtitle: 'Daily/Weekly/Monthly P&L charts, win rate, profit factor, drawdown, AI risk & tax.',
  },
  system_health: {
    title: 'System Health & Broker Reconciliation',
    subtitle: 'Live Backend, Google AI, NVIDIA AI, Broker API, Firestore & reconciliation logs.',
  },
  ai_chat: {
    title: 'AI Chat Assistant',
    subtitle: 'Dual AI powered (Google Gemini + NVIDIA Nemotron) — answered strictly from your live data.',
    maxWidth: 'max-w-3xl',
  },
};

function WorkspaceShell() {
  const {
    user,
    authReady,
    signingIn,
    authError,
    signInWithGoogle,
    signOutUser,
    activePage,
    setActivePage,
    openModal,
    setOpenModal,
    selectedBroker,
    brokerConnected,
    inrWalletBalance,
    autoPilot,
  } = useTradingWorkspace();

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="vision-glass rounded-2xl px-6 py-4 flex items-center gap-3 text-sm text-white/75">
          <Activity className="w-4 h-4 text-amber-400 animate-spin" />
          <span>Loading LaxmiAI Workspace...</span>
        </div>
      </div>
    );
  }

  // Clean VisionOS Sign-In Screen (Strict 3-Zone Header + Centered Frosted Glass Card)
  if (!user) {
    const isEmbeddedIframe =
      typeof window !== 'undefined' && window.self !== window.top;
    const currentAppHref =
      typeof window !== 'undefined' ? window.location.href : '/';

    return (
      <div className="min-h-screen text-white flex flex-col">
        <header className="vision-header sticky top-0 z-30 flex items-center justify-between gap-8 px-6 lg:px-12 py-4">
          <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            Laxmi<span className="text-amber-400">AI</span>
          </span>

          <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-white/60">
            <span className="whitespace-nowrap shrink-0">CoinDCX & Delta Exchange</span>
            <span className="whitespace-nowrap shrink-0">Dual AI Engine</span>
            <span className="whitespace-nowrap shrink-0">AI Risk Guard</span>
            <span className="whitespace-nowrap shrink-0">Daily Net Reports</span>
          </nav>

          <button
            type="button"
            disabled={signingIn}
            onClick={() => void signInWithGoogle()}
            className="px-4 py-2 text-xs font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {signingIn ? 'Signing in...' : 'Sign in with Google'}
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-lg w-full vision-glass rounded-2xl p-8 space-y-6">
            <div className="space-y-3">
              <h1
                className="text-2xl sm:text-3xl font-bold tracking-tight text-white"
                style={{ textWrap: 'balance' }}
              >
                Autonomous real-broker crypto trading with zero guesswork.
              </h1>
              <p className="text-sm text-white/60 leading-relaxed">
                Connect your real CoinDCX or Delta Exchange API keys, enter your investment amount
                and desired net profit target, and let LaxmiAI manage dual-AI research,
                institutional strategies, ATR risk factor, active exits, and daily reports.
              </p>
            </div>

            {authError && (
              <p role="alert" className="text-xs text-red-400 leading-relaxed">
                {authError}
              </p>
            )}

            <div className="space-y-3">
              <button
                type="button"
                disabled={signingIn}
                onClick={() => void signInWithGoogle()}
                className="w-full py-3 px-4 text-sm font-semibold rounded-xl bg-amber-400 text-[#080A0F] hover:bg-amber-300 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
              >
                {signingIn ? 'Opening Google Sign-In...' : 'Continue with Google'}
              </button>

              {(isEmbeddedIframe || Boolean(authError)) && (
                <a
                  href={currentAppHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-2.5 px-4 text-xs font-medium rounded-xl border border-white/15 bg-white/[0.04] text-white/80 hover:text-white hover:border-amber-400/60 transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open App in New Tab (if browser blocks embedded popups)</span>
                </a>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;
  const activeModalMeta = openModal ? MODAL_META[openModal] : null;

  return (
    <div className="min-h-screen text-white flex flex-col">
      {/* Strict Clean 3-Zone VisionOS Translucent Glass Top Bar */}
      <header className="vision-header sticky top-0 z-30 flex items-center justify-between gap-4 px-5 lg:px-8 py-3.5">
        {/* Zone 1: Brand */}
        <button
          type="button"
          onClick={() => {
            setOpenModal(null);
            setActivePage('home');
          }}
          className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          Laxmi<span className="text-amber-400">AI</span>
        </button>

        {/* Zone 2: Clean Primary Page Navigation (Home | Features) */}
        <nav aria-label="Primary Navigation" className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => setActivePage('home')}
            className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activePage === 'home' ? 'text-white' : 'text-white/55 hover:text-white'
            }`}
          >
            Home
            {activePage === 'home' && (
              <span className="absolute left-0 right-0 -bottom-1 h-0.5 bg-amber-400 rounded-full" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActivePage('features')}
            className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activePage === 'features' ? 'text-white' : 'text-white/55 hover:text-white'
            }`}
          >
            Features
            {activePage === 'features' && (
              <span className="absolute left-0 right-0 -bottom-1 h-0.5 bg-amber-400 rounded-full" />
            )}
          </button>
        </nav>

        {/* Zone 3: Top-Right Add Broker Button + Sign Out */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setOpenModal('broker')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              brokerConnected
                ? 'border border-emerald-400/35 bg-emerald-400/10 text-white hover:border-emerald-300/60'
                : 'bg-amber-400 text-[#080A0F] hover:bg-amber-300'
            }`}
          >
            <KeyRound
              className={`w-3.5 h-3.5 ${brokerConnected ? 'text-emerald-400' : 'text-[#080A0F]'}`}
            />
            <span>
              {brokerConnected
                ? `${getBrokerDisplayName(activeBroker)} · ${formatInr(inrWalletBalance, 0)}`
                : 'Add Broker'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void signOutUser()}
            aria-label="Sign Out"
            title="Sign Out"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border border-white/12 bg-white/[0.04] text-white/70 hover:text-white hover:border-white/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      {/* Main Centered Workspace */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 pb-24">
        {activePage === 'home' ? <HomeQuickStart /> : <FeaturesGridPage />}
      </main>

      {/* Floating VisionOS Glass AI Chat Assistant Button */}
      <button
        type="button"
        onClick={() => setOpenModal('ai_chat')}
        aria-label="Open LaxmiAI Chat Assistant"
        className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-2xl vision-glass border-amber-400/40 text-amber-300 hover:text-white hover:border-amber-300/70 transition-colors whitespace-nowrap cursor-pointer"
      >
        <MessageSquare className="w-4 h-4 text-amber-400" />
        <span>Ask LaxmiAI</span>
      </button>

      {/* Feature Modal Window Router */}
      <FeatureModal
        open={openModal !== null}
        title={activeModalMeta?.title ?? ''}
        subtitle={activeModalMeta?.subtitle}
        maxWidthClass={activeModalMeta?.maxWidth ?? 'max-w-5xl'}
        onClose={() => setOpenModal(null)}
      >
        {openModal === 'broker' && <BrokerConnectPanel />}
        {openModal === 'future_schedule' && <FutureScheduleModalView />}
        {openModal === 'ai_activity' && <AutonomousAiView />}
        {openModal === 'portfolio_positions' && <RealPositionsView />}
        {openModal === 'trade_history' && <TradeHistoryView />}
        {openModal === 'strategy_library' && <AutonomousStrategyView />}
        {openModal === 'backtest_paper' && <BacktestPaperView />}
        {openModal === 'market_intelligence' && <MarketIntelligenceView />}
        {openModal === 'analytics_reports' && <DailyReportView />}
        {openModal === 'system_health' && <SystemHealthView />}
        {openModal === 'ai_chat' && <AiChatAssistantView />}
      </FeatureModal>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <TradingWorkspaceProvider>
        <WorkspaceShell />
      </TradingWorkspaceProvider>
    </ErrorBoundary>
  );
}
