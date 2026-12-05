import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Layers, RefreshCw } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { calculateNetTradeBreakdown } from '../engine/riskEngine';
import { formatCryptoQty, formatInr, formatSignedInr } from '../utils/format';

export interface UnifiedTakenTradeRow {
  id: string;
  instrument: string;
  rawPair: string;
  marketType: 'Spot' | 'Futures' | 'Options';
  direction: 'BUY / LONG' | 'SELL / SHORT';
  strategyUsed: string;
  entryPrice: number;
  currentOrExitPrice: number;
  quoteCurrency: 'INR' | 'USD';
  quantityLabel: string;
  investedInr: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  pnlInr: number;
  pnlKind: 'UNREALIZED' | 'REALIZED';
  status:
    | 'Open'
    | 'Partial Exit'
    | 'Closed - Target Hit'
    | 'Closed - SL Hit'
    | 'Closed';
  isOpen: boolean;
  timestampMs: number;
}

function formatInstrumentPair(pair: string): string {
  const clean = pair.trim().toUpperCase();
  if (clean.includes('/') || clean.includes('-')) return clean;
  if (clean.endsWith('USDT') && clean.length > 4) {
    return `${clean.slice(0, -4)}/USDT`;
  }
  if (clean.endsWith('INR') && clean.length > 3) {
    return `${clean.slice(0, -3)}/INR`;
  }
  if (clean.endsWith('USD') && clean.length > 3) {
    return `${clean.slice(0, -3)}/USD`;
  }
  return clean;
}

function inferMarketType(
  pair: string,
  explicitType?: 'SPOT' | 'FUTURES' | 'OPTIONS',
  broker?: string
): 'Spot' | 'Futures' | 'Options' {
  if (explicitType === 'OPTIONS') return 'Options';
  if (explicitType === 'FUTURES') return 'Futures';
  if (explicitType === 'SPOT') return 'Spot';
  const upper = pair.toUpperCase();
  if (/^(C|P)-/.test(upper) || /-(C|P)$/.test(upper)) return 'Options';
  if (broker === 'delta_india' || upper.endsWith('USD') || upper.endsWith('USDT')) {
    return 'Futures';
  }
  return 'Spot';
}

function formatTradePrice(price: number, quoteCurrency: 'INR' | 'USD'): string {
  if (!Number.isFinite(price) || price <= 0) return '—';
  if (quoteCurrency === 'USD') {
    return `$${price.toLocaleString('en-US', {
      minimumFractionDigits: price < 10 ? 4 : 2,
      maximumFractionDigits: price < 10 ? 4 : 2,
    })}`;
  }
  return formatInr(price);
}

interface ActiveTakenTradesSectionProps {
  /** When true, shows a quick button to open the full Portfolio & Active Trades modal */
  showPortfolioLink?: boolean;
  /** Optional custom heading */
  title?: string;
}

export function ActiveTakenTradesSection({
  showPortfolioLink = false,
  title = 'Active & Taken Trades',
}: ActiveTakenTradesSectionProps) {
  const {
    setOpenModal,
    selectedBroker,
    brokerConnected,
    connectingBroker,
    refreshBrokerData,
    activeSession,
    autoPilot,
    positions,
    tickers,
  } = useTradingWorkspace();

  const [filterTab, setFilterTab] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;

  const tickerByPair = useMemo(() => {
    const map = new Map<string, { bidInr: number; askInr: number; lastPriceInr: number }>();
    for (const t of tickers) {
      map.set(t.pair.toUpperCase(), {
        bidInr: t.bidInr || t.lastPriceInr,
        askInr: t.askInr || t.lastPriceInr,
        lastPriceInr: t.lastPriceInr,
      });
    }
    return map;
  }, [tickers]);

  const unifiedTrades = useMemo<UnifiedTakenTradeRow[]>(() => {
    const rows: UnifiedTakenTradeRow[] = [];
    const seenPositionIds = new Set<string>();
    const seenOpenSymbols = new Set<string>();

    // 1. Live AI-Managed Active Positions for the current isolated session ONLY
    const sessionMatchesBackend =
      !activeSession || !autoPilot?.sessionId || autoPilot.sessionId === activeSession.id;
    const activePositionsList = sessionMatchesBackend
      ? autoPilot?.activePositions?.length
        ? autoPilot.activePositions
        : autoPilot?.activePosition
          ? [autoPilot.activePosition]
          : []
      : [];
    for (const activePos of activePositionsList) {
      seenPositionIds.add(activePos.positionId);
      seenOpenSymbols.add(activePos.pair.toUpperCase());

      const isShort =
        activePos.direction === 'SHORT' || activePos.strategyUsed?.includes('[SHORT]');
      const tk = tickerByPair.get(activePos.pair.toUpperCase());
      const liveMark =
        autoPilot?.livePositionBidsInr?.[activePos.pair] ??
        (activePos.positionId === autoPilot?.activePosition?.positionId
          ? autoPilot?.livePositionBidInr
          : null) ??
        (isShort ? tk?.askInr : tk?.bidInr) ??
        tk?.lastPriceInr ??
        activePos.entryPriceInr;
      const isCoinDcxSpot = activePos.broker === 'coindcx' && activePos.marketType !== 'FUTURES' && !isShort;
      const preview = calculateNetTradeBreakdown({
        quantity: activePos.quantity,
        entryPriceInr: activePos.entryPriceInr,
        exitPriceInr: liveMark,
        feePct: isCoinDcxSpot ? 0.2 : 0.05,
        slippagePct: 0,
        tdsPct: isCoinDcxSpot ? 1.0 : 0.0,
        gstPct: 18.0,
        direction: isShort ? 'SHORT' : 'LONG',
      });
      const unrealizedNet =
        preview.netCashInflowInr - (activePos.grossBuyInr + activePos.buyFeeGstInr);

      rows.push({
        id: `active_${activePos.positionId}`,
        instrument: formatInstrumentPair(activePos.pair),
        rawPair: activePos.pair,
        marketType: inferMarketType(
          activePos.pair,
          activePos.marketType || (isShort ? 'FUTURES' : undefined),
          activePos.broker
        ),
        direction: isShort ? 'SELL / SHORT' : 'BUY / LONG',
        strategyUsed: activePos.strategyUsed || 'LaxmiAI Autonomous Quant',
        entryPrice: activePos.entryPriceInr,
        currentOrExitPrice: liveMark,
        quoteCurrency: 'INR',
        quantityLabel: formatCryptoQty(activePos.quantity),
        investedInr: activePos.grossBuyInr,
        stopLossPrice: activePos.stopLossInr,
        takeProfitPrice: activePos.targetPriceInr,
        pnlInr: unrealizedNet,
        pnlKind: 'UNREALIZED',
        status: 'Open',
        isOpen: true,
        timestampMs: activePos.openedAt || Date.now(),
      });
    }

    // 2. Direct Live Exchange Open Positions (e.g. Delta Futures/Options or synced exchange positions)
    for (const bp of autoPilot?.brokerOpenPositions ?? []) {
      const symKey = bp.symbol.toUpperCase();
      if (seenOpenSymbols.has(symKey)) continue;
      seenOpenSymbols.add(symKey);

      rows.push({
        id: `broker_open_${bp.id}`,
        instrument: formatInstrumentPair(bp.symbol),
        rawPair: bp.symbol,
        marketType: inferMarketType(bp.symbol, undefined, activeBroker),
        direction: bp.side === 'SHORT' ? 'SELL / SHORT' : 'BUY / LONG',
        strategyUsed: `${getBrokerDisplayName(activeBroker)} Live Position`,
        entryPrice: bp.entryPrice,
        currentOrExitPrice: bp.markPrice || bp.entryPrice,
        quoteCurrency: bp.quoteCurrency,
        quantityLabel: String(bp.size),
        investedInr: bp.marginInr,
        stopLossPrice: null,
        takeProfitPrice: null,
        pnlInr: bp.unrealizedPnlInr,
        pnlKind: 'UNREALIZED',
        status: 'Open',
        isOpen: true,
        timestampMs: autoPilot?.lastSyncedAt || Date.now(),
      });
    }

    // 3. Reconciled Positions for the CURRENT Isolated Session ONLY (past sessions live strictly in Trade History)
    const currentSessionPositions = activeSession
      ? positions.filter((p) => p.sessionId === activeSession.id)
      : [];
    for (const pos of currentSessionPositions) {
      if (seenPositionIds.has(pos.id)) continue;
      seenPositionIds.add(pos.id);

      const isOpen = pos.status === 'OPEN';
      const isShort = pos.direction === 'SHORT' || pos.strategyTag.includes('[SHORT]');
      const tk = tickerByPair.get(pos.pair.toUpperCase());
      const livePx = isOpen
        ? ((isShort ? tk?.askInr : tk?.bidInr) ?? tk?.lastPriceInr ?? pos.entryPriceInr)
        : pos.exitPriceInr > 0
          ? pos.exitPriceInr
          : pos.entryPriceInr;

      let pnlInr = pos.netRealizedPnlInr;
      if (isOpen) {
        const isSpotInr = pos.pair.toUpperCase().endsWith('INR') && !isShort;
        const preview = calculateNetTradeBreakdown({
          quantity: pos.quantity,
          entryPriceInr: pos.entryPriceInr,
          exitPriceInr: livePx,
          feePct: isSpotInr ? 0.2 : 0.05,
          slippagePct: 0,
          tdsPct: isSpotInr ? 1.0 : 0.0,
          gstPct: 18.0,
          direction: isShort ? 'SHORT' : 'LONG',
        });
        pnlInr = preview.netCashInflowInr - (pos.grossBuyInr + pos.buyFeeGstInr);
      }

      let status: UnifiedTakenTradeRow['status'] = 'Open';
      if (!isOpen) {
        const hitTargetPrice = isShort
          ? pos.targetPriceInr > 0 && pos.exitPriceInr > 0 && pos.exitPriceInr <= pos.targetPriceInr * 1.002
          : pos.targetPriceInr > 0 && pos.exitPriceInr >= pos.targetPriceInr * 0.998;
        const hitStopPrice = isShort
          ? pos.stopLossInr > 0 && pos.exitPriceInr >= pos.stopLossInr * 0.997
          : pos.stopLossInr > 0 && pos.exitPriceInr > 0 && pos.exitPriceInr <= pos.stopLossInr * 1.003;
        if (hitTargetPrice || pos.netRealizedPnlInr > 0) {
          status = 'Closed - Target Hit';
        } else if (hitStopPrice || pos.netRealizedPnlInr < 0) {
          status = 'Closed - SL Hit';
        } else {
          status = 'Closed';
        }
      }

      const cleanStrategy = pos.strategyTag.replace(/\s+#[a-zA-Z0-9_-]+$/, '').trim() || 'LaxmiAI Quant';

      rows.push({
        id: `pos_${pos.id}`,
        instrument: formatInstrumentPair(pos.pair),
        rawPair: pos.pair,
        marketType: inferMarketType(pos.pair, isShort ? 'FUTURES' : undefined, activeBroker),
        direction: isShort ? 'SELL / SHORT' : 'BUY / LONG',
        strategyUsed: cleanStrategy,
        entryPrice: pos.entryPriceInr,
        currentOrExitPrice: livePx,
        quoteCurrency: 'INR',
        quantityLabel: formatCryptoQty(pos.quantity),
        investedInr: pos.grossBuyInr,
        stopLossPrice: pos.stopLossInr > 0 ? pos.stopLossInr : null,
        takeProfitPrice: pos.targetPriceInr > 0 ? pos.targetPriceInr : null,
        pnlInr,
        pnlKind: isOpen ? 'UNREALIZED' : 'REALIZED',
        status,
        isOpen,
        timestampMs: pos.updatedAt?.toMillis?.() ?? pos.createdAt?.toMillis?.() ?? 0,
      });
    }

    return rows.sort((a, b) => {
      if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
      return b.timestampMs - a.timestampMs;
    });
  }, [
    activeSession,
    autoPilot?.sessionId,
    autoPilot?.activePositions,
    autoPilot?.activePosition,
    autoPilot?.livePositionBidsInr,
    autoPilot?.livePositionBidInr,
    autoPilot?.brokerOpenPositions,
    autoPilot?.lastSyncedAt,
    positions,
    tickerByPair,
    activeBroker,
  ]);

  const filteredRows = useMemo(() => {
    if (filterTab === 'OPEN') return unifiedTrades.filter((r) => r.isOpen);
    if (filterTab === 'CLOSED') return unifiedTrades.filter((r) => !r.isOpen);
    return unifiedTrades;
  }, [unifiedTrades, filterTab]);

  const openCount = useMemo(() => unifiedTrades.filter((r) => r.isOpen).length, [unifiedTrades]);
  const closedCount = unifiedTrades.length - openCount;
  const totalUnrealizedInr = useMemo(
    () => unifiedTrades.filter((r) => r.isOpen).reduce((acc, r) => acc + r.pnlInr, 0),
    [unifiedTrades]
  );
  const totalRealizedInr = useMemo(
    () => unifiedTrades.filter((r) => !r.isOpen).reduce((acc, r) => acc + r.pnlInr, 0),
    [unifiedTrades]
  );

  const statusTextColor = (status: UnifiedTakenTradeRow['status']): string => {
    if (status === 'Open') return 'text-amber-300';
    if (status === 'Partial Exit') return 'text-amber-300';
    if (status === 'Closed - Target Hit') return 'text-emerald-400';
    if (status === 'Closed - SL Hit') return 'text-red-400';
    return 'text-white/65';
  };

  return (
    <section className="vision-glass rounded-2xl overflow-hidden">
      {/* Header + Live P&L Strip + Filters */}
      <div className="px-6 py-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-300 shrink-0" />
              <span>{title}</span>
            </h2>
            <span className="text-xs font-mono text-white/50 tabular-nums">
              {openCount} Open · {closedCount} Closed
            </span>
          </div>
          <p className="text-xs text-white/55 mt-0.5">
            Live synchronized feed of every AI-taken trade with real-time price, SL/TP levels, and
            net P&L.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 vision-input rounded-lg">
            {(['ALL', 'OPEN', 'CLOSED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilterTab(tab)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  filterTab === tab
                    ? 'bg-white/[0.12] text-white'
                    : 'text-white/55 hover:text-white'
                }`}
              >
                {tab === 'ALL'
                  ? `All (${unifiedTrades.length})`
                  : tab === 'OPEN'
                    ? `Open (${openCount})`
                    : `Closed (${closedCount})`}
              </button>
            ))}
          </div>

          {brokerConnected && (
            <button
              type="button"
              disabled={connectingBroker}
              onClick={() => void refreshBrokerData()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/12 bg-white/[0.04] text-white/80 hover:text-white hover:border-white/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${connectingBroker ? 'animate-spin' : ''}`} />
              <span>Sync</span>
            </button>
          )}

          {showPortfolioLink && (
            <button
              type="button"
              onClick={() => setOpenModal('portfolio_positions')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/12 bg-white/[0.04] text-amber-300 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Full Portfolio</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Live P&L Summary Sub-bar */}
      <div className="px-6 py-2.5 border-b border-white/10 bg-black/20 flex flex-wrap items-center justify-between gap-4 text-xs font-mono tabular-nums">
        <div className="flex flex-wrap items-center gap-4">
          <span className="text-white/55">
            Live Unrealized P&L:{' '}
            <strong
              className={
                totalUnrealizedInr > 0
                  ? 'text-emerald-400'
                  : totalUnrealizedInr < 0
                    ? 'text-red-400'
                    : 'text-white/80'
              }
            >
              {formatSignedInr(totalUnrealizedInr)}
            </strong>
          </span>
          <span className="text-white/20" aria-hidden="true">
            |
          </span>
          <span className="text-white/55">
            Realized Net P&L:{' '}
            <strong
              className={
                totalRealizedInr > 0
                  ? 'text-emerald-400'
                  : totalRealizedInr < 0
                    ? 'text-red-400'
                    : 'text-white/80'
              }
            >
              {formatSignedInr(totalRealizedInr)}
            </strong>
          </span>
        </div>
        <span className="text-white/45 font-sans">
          {brokerConnected
            ? `Synced with ${getBrokerDisplayName(activeBroker)}`
            : 'Connect broker to execute & stream live trades'}
        </span>
      </div>

      {/* Trade Rows */}
      {filteredRows.length === 0 ? (
        <div className="px-6 py-8 text-center space-y-1.5">
          <p className="text-xs font-medium text-white/75">
            {filterTab === 'OPEN'
              ? 'No open trades right now.'
              : filterTab === 'CLOSED'
                ? 'No closed trades recorded yet.'
                : 'No trades taken by LaxmiAI yet.'}
          </p>
          <p className="text-xs text-white/45">
            {brokerConnected
              ? 'Once you press Start Trading and live quantitative signals meet entry criteria, every active and closed trade will appear here in real time.'
              : 'Connect CoinDCX or Delta Exchange via Add Broker and start autonomous trading to view live trades here.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-white/50 border-b border-white/10 bg-white/[0.025]">
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Coin / Market</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Direction & Strategy</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Entry Price</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Live / Exit</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Qty / Invested</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">SL / TP</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Net P&L</th>
                <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10 font-mono tabular-nums">
              {filteredRows.map((row) => (
                <tr
                  key={row.id}
                  className={`transition-colors ${
                    row.isOpen ? 'bg-emerald-500/[0.04] hover:bg-emerald-500/[0.07]' : 'hover:bg-white/[0.035]'
                  }`}
                >
                  {/* Coin / Instrument & Market Type */}
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="font-semibold text-white">{row.instrument}</div>
                    <div className="text-[11px] font-sans text-white/50">{row.marketType}</div>
                  </td>

                  {/* Direction & Strategy Used */}
                  <td className="py-3 px-3">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold tracking-wide whitespace-nowrap border ${
                        row.direction.startsWith('BUY')
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                          : 'bg-rose-500/15 text-rose-300 border-rose-400/30'
                      }`}
                    >
                      {row.direction}
                    </span>
                    <div className="text-[11px] font-sans text-white/60 max-w-[190px] truncate mt-1">
                      {row.strategyUsed}
                    </div>
                  </td>

                  {/* Entry Price */}
                  <td className="py-3 px-3 text-right text-white/90 whitespace-nowrap">
                    {formatTradePrice(row.entryPrice, row.quoteCurrency)}
                  </td>

                  {/* Current Live Price / Exit Price */}
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <div className={row.isOpen ? 'text-amber-300 font-semibold' : 'text-white/80'}>
                      {formatTradePrice(row.currentOrExitPrice, row.quoteCurrency)}
                    </div>
                    <div className="text-[10px] font-sans text-white/45">
                      {row.isOpen ? 'Live' : 'Exit'}
                    </div>
                  </td>

                  {/* Quantity & Invested Amount */}
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <div className="text-white/90">{row.quantityLabel}</div>
                    <div className="text-[11px] text-white/50">
                      {row.investedInr > 0 ? formatInr(row.investedInr, 0) : '—'}
                    </div>
                  </td>

                  {/* Stop-Loss (SL) & Take-Profit (TP) */}
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <div className="text-red-400">
                      SL {row.stopLossPrice ? formatTradePrice(row.stopLossPrice, row.quoteCurrency) : '—'}
                    </div>
                    <div className="text-emerald-400">
                      TP {row.takeProfitPrice ? formatTradePrice(row.takeProfitPrice, row.quoteCurrency) : '—'}
                    </div>
                  </td>

                  {/* Live Unrealized / Realized Net P&L */}
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <div
                      className={`font-semibold ${
                        row.pnlInr > 0
                          ? 'text-emerald-400'
                          : row.pnlInr < 0
                            ? 'text-red-400'
                            : 'text-white/75'
                      }`}
                    >
                      {formatSignedInr(row.pnlInr)}
                    </div>
                    <div className="text-[10px] font-sans text-white/45">
                      {row.pnlKind === 'UNREALIZED' ? 'Unrealized' : 'Realized Net'}
                    </div>
                  </td>

                  {/* Status */}
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <span className={`font-sans font-semibold ${statusTextColor(row.status)}`}>
                      {row.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
