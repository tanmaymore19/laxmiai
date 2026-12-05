import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import {
  formatInr,
  formatSignedInr,
} from '../utils/format';
import { AutonomousRiskView } from './AutonomousRiskView';
import { LearnedPatternsSection } from './LearnedPatternsSection';
import { RealCapitalTaxView } from './RealCapitalTaxView';

type ReportGranularity = 'DAILY' | 'WEEKLY' | 'MONTHLY';
type AnalyticsSubTab = 'reports' | 'memory' | 'risk' | 'tax';

interface AggregatedReportRow {
  bucketKey: string;
  displayLabel: string;
  tradesCount: number;
  winsCount: number;
  grossPnlInr: number;
  feesGstInr: number;
  tdsInr: number;
  netPnlInr: number;
  cumulativeNetInr: number;
}

function getIsoWeekKey(dt: Date): { key: string; label: string } {
  const temp = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
  const dayNum = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((temp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const key = `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  return { key, label: `Week ${weekNo}, ${temp.getUTCFullYear()}` };
}

export function DailyReportView() {
  const {
    selectedBroker,
    brokerConnected,
    positions,
    realTradeHistory,
    autoPilot,
    totalLifetimeNetProfitInr,
    todayNetProfitInr,
    totalClosedTradesCount,
    overallWinRatePct,
  } = useTradingWorkspace();

  const [subTab, setSubTab] = useState<AnalyticsSubTab>('reports');
  const [granularity, setGranularity] = useState<ReportGranularity>('DAILY');

  const activeBroker = autoPilot?.brokerVerified ? autoPilot.activeBroker : selectedBroker;

  const { rowsAsc, rowsDesc, totalFrictionInr, profitFactor, maxDrawdownInr } = useMemo(() => {
    const closed = positions
      .filter((p) => p.status === 'CLOSED')
      .slice()
      .sort(
        (a, b) =>
          (a.updatedAt?.toMillis?.() ?? a.createdAt?.toMillis?.() ?? 0) -
          (b.updatedAt?.toMillis?.() ?? b.createdAt?.toMillis?.() ?? 0)
      );

    const byBucket = new Map<string, Omit<AggregatedReportRow, 'cumulativeNetInr'>>();
    let frictionSum = 0;
    let grossWinSum = 0;
    let grossLossAbsSum = 0;

    let runningEquity = 0;
    let peakEquity = 0;
    let maxDd = 0;

    for (const p of closed) {
      const dt = p.updatedAt?.toDate?.() ?? p.createdAt?.toDate?.() ?? new Date();
      let bucketKey = '';
      let displayLabel = '';

      if (granularity === 'DAILY') {
        bucketKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
          dt.getDate()
        ).padStart(2, '0')}`;
        displayLabel = dt.toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
      } else if (granularity === 'WEEKLY') {
        const wk = getIsoWeekKey(dt);
        bucketKey = wk.key;
        displayLabel = wk.label;
      } else {
        bucketKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        displayLabel = dt.toLocaleDateString('en-IN', {
          month: 'short',
          year: 'numeric',
        });
      }

      const fees = p.buyFeeGstInr + p.sellFeeGstInr;
      const tds = p.sellTdsInr;
      const isShort = p.direction === 'SHORT' || p.strategyTag.includes('[SHORT]');
      const grossPnl = isShort
        ? p.quantity * (p.entryPriceInr - p.exitPriceInr)
        : p.quantity * (p.exitPriceInr - p.entryPriceInr);
      frictionSum += fees + tds;

      if (p.netRealizedPnlInr > 0) grossWinSum += p.netRealizedPnlInr;
      else grossLossAbsSum += Math.abs(p.netRealizedPnlInr);

      runningEquity += p.netRealizedPnlInr;
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      const dd = peakEquity - runningEquity;
      if (dd > maxDd) maxDd = dd;

      const existing = byBucket.get(bucketKey) || {
        bucketKey,
        displayLabel,
        tradesCount: 0,
        winsCount: 0,
        grossPnlInr: 0,
        feesGstInr: 0,
        tdsInr: 0,
        netPnlInr: 0,
      };

      existing.tradesCount += 1;
      if (p.netRealizedPnlInr > 0) existing.winsCount += 1;
      existing.grossPnlInr += grossPnl;
      existing.feesGstInr += fees;
      existing.tdsInr += tds;
      existing.netPnlInr += p.netRealizedPnlInr;
      byBucket.set(bucketKey, existing);
    }

    const asc = Array.from(byBucket.values()).sort((a, b) =>
      a.bucketKey.localeCompare(b.bucketKey)
    );
    let runningNet = 0;
    const withCumulative: AggregatedReportRow[] = asc.map((row) => {
      runningNet += row.netPnlInr;
      return {
        ...row,
        cumulativeNetInr: runningNet,
      };
    });

    const pf =
      grossLossAbsSum > 0 ? grossWinSum / grossLossAbsSum : grossWinSum > 0 ? 9.99 : 0;

    return {
      rowsAsc: withCumulative,
      rowsDesc: withCumulative.slice().reverse(),
      totalFrictionInr: frictionSum,
      profitFactor: pf,
      maxDrawdownInr: maxDd,
    };
  }, [positions, granularity]);

  const chartData = useMemo(() => {
    if (rowsAsc.length === 0) return null;
    const values = rowsAsc.map((r) => r.netPnlInr);
    const maxAbs = Math.max(1, ...values.map((v) => Math.abs(v)));
    return { maxAbs, bars: rowsAsc.slice(-18) };
  }, [rowsAsc]);

  const brokerDailyFillSummary = useMemo(() => {
    const map = new Map<
      string,
      { dateKey: string; displayDate: string; buys: number; sells: number; totalFills: number }
    >();
    for (const fill of realTradeHistory) {
      const dt = new Date(fill.timestamp);
      const dateKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
        dt.getDate()
      ).padStart(2, '0')}`;
      const displayDate = dt.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      const rec = map.get(dateKey) || {
        dateKey,
        displayDate,
        buys: 0,
        sells: 0,
        totalFills: 0,
      };
      rec.totalFills += 1;
      if (fill.side === 'buy') rec.buys += 1;
      else rec.sells += 1;
      map.set(dateKey, rec);
    }
    return Array.from(map.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [realTradeHistory]);

  const handleDownloadCsv = () => {
    const headers = [
      'Period',
      'Closed_Trades',
      'Winning_Trades',
      'Gross_PnL_INR',
      'Fees_Plus_GST_INR',
      'TDS_INR',
      'Net_Realized_Profit_INR',
      'Cumulative_Net_Profit_INR',
    ];
    const lines = rowsDesc.map((r) =>
      [
        r.bucketKey,
        r.tradesCount,
        r.winsCount,
        r.grossPnlInr.toFixed(2),
        r.feesGstInr.toFixed(2),
        r.tdsInr.toFixed(2),
        r.netPnlInr.toFixed(2),
        r.cumulativeNetInr.toFixed(2),
      ].join(',')
    );
    const csv = [headers.join(','), ...lines].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laxmiai_${granularity.toLowerCase()}_report_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Sub-Section Switcher (Preserves AI Risk Factor & Tax Ledger alongside Analytics) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 vision-glass rounded-lg">
          {(
            [
              { id: 'reports', label: 'P&L Analytics & Reports' },
              { id: 'memory', label: 'AI Pattern Memory' },
              { id: 'risk', label: 'AI Risk Factor' },
              { id: 'tax', label: 'Capital & Tax Ledger' },
            ] as { id: AnalyticsSubTab; label: string }[]
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === t.id
                  ? 'bg-white/[0.11] text-amber-300'
                  : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {subTab === 'reports' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 vision-glass rounded-lg">
              {(['DAILY', 'WEEKLY', 'MONTHLY'] as ReportGranularity[]).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGranularity(g)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    granularity === g
                      ? 'bg-white/[0.11] text-[#F3F4F6]'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  {g === 'DAILY' ? 'Daily' : g === 'WEEKLY' ? 'Weekly' : 'Monthly'}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={rowsDesc.length === 0}
              onClick={handleDownloadCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-white/12 text-[#F3F4F6] hover:border-amber-400/60 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download CSV
            </button>
          </div>
        )}
      </div>

      {subTab === 'memory' && <LearnedPatternsSection />}
      {subTab === 'risk' && <AutonomousRiskView />}
      {subTab === 'tax' && <RealCapitalTaxView />}

      {subTab === 'reports' && (
        <>
          {/* KPI Summary Strip (6 Real Performance Metrics) */}
          <section className="vision-glass rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/12">
              <h2 className="text-base font-semibold text-[#F3F4F6]">
                Analytics & {granularity === 'DAILY' ? 'Daily' : granularity === 'WEEKLY' ? 'Weekly' : 'Monthly'} Performance Report
              </h2>
              <p className="text-xs text-[#9CA3AF] mt-0.5">
                100% real realized P&L after exchange brokerage, 18% GST, and applicable TDS.
              </p>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Lifetime Net Profit</p>
                <p
                  className={`text-base font-semibold ${
                    totalLifetimeNetProfitInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {formatSignedInr(totalLifetimeNetProfitInr)}
                </p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Today Net P&L</p>
                <p
                  className={`text-base font-semibold ${
                    todayNetProfitInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {formatSignedInr(todayNetProfitInr)}
                </p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Win Rate</p>
                <p className="text-base font-semibold text-[#F3F4F6]">
                  {overallWinRatePct.toFixed(1)}%
                </p>
                <p className="text-[11px] font-sans text-[#9CA3AF]">{totalClosedTradesCount} trades</p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Profit Factor</p>
                <p className="text-base font-semibold text-amber-300">{profitFactor.toFixed(2)}</p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Max Drawdown</p>
                <p className="text-base font-semibold text-red-400">
                  -{formatInr(maxDrawdownInr)}
                </p>
              </div>
              <div className="p-4 space-y-1">
                <p className="text-xs font-sans text-[#9CA3AF]">Fees + GST + TDS</p>
                <p className="text-base font-semibold text-[#F3F4F6]">
                  {formatInr(totalFrictionInr)}
                </p>
              </div>
            </div>
          </section>

          {/* P&L Bar Chart */}
          {chartData && (
            <section className="vision-glass rounded-2xl p-6 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#F3F4F6]">
                  {granularity === 'DAILY'
                    ? 'Daily'
                    : granularity === 'WEEKLY'
                      ? 'Weekly'
                      : 'Monthly'}{' '}
                  Realized Net P&L Chart
                </span>
                <span className="font-mono text-[#9CA3AF]">
                  Showing {chartData.bars.length} period(s)
                </span>
              </div>
              <svg
                viewBox="0 0 640 150"
                className="w-full h-36 bg-black/35 rounded-lg border border-white/12"
                role="img"
                aria-label="Realized P&L chart"
              >
                <line x1="0" y1="75" x2="640" y2="75" stroke="#222733" strokeWidth="1" />
                {chartData.bars.map((bar, idx) => {
                  const slotW = 640 / Math.max(1, chartData.bars.length);
                  const barW = Math.min(34, slotW * 0.6);
                  const x = idx * slotW + (slotW - barW) / 2;
                  const h = Math.max(3, (Math.abs(bar.netPnlInr) / chartData.maxAbs) * 58);
                  const y = bar.netPnlInr >= 0 ? 75 - h : 75;
                  return (
                    <rect
                      key={bar.bucketKey}
                      x={x}
                      y={y}
                      width={barW}
                      height={h}
                      rx="2"
                      fill={bar.netPnlInr >= 0 ? '#16A34A' : '#DC2626'}
                    >
                      <title>
                        {bar.displayLabel}: {formatSignedInr(bar.netPnlInr)}
                      </title>
                    </rect>
                  );
                })}
              </svg>
            </section>
          )}

          {/* Aggregated Period Table */}
          <section className="vision-glass rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/12">
              <h3 className="text-sm font-semibold text-[#F3F4F6]">
                {granularity === 'DAILY'
                  ? 'Daily'
                  : granularity === 'WEEKLY'
                    ? 'Weekly'
                    : 'Monthly'}{' '}
                Realized Profit & Friction Breakdown
              </h3>
            </div>

            {rowsDesc.length === 0 ? (
              <div className="p-6 text-xs text-[#9CA3AF]">
                No closed autonomous trades yet. Realized session summaries populate automatically
                when LaxmiAI completes its first real trade.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                      <th className="py-2.5 px-4 font-medium">Period</th>
                      <th className="py-2.5 px-3 font-medium text-right">Trades</th>
                      <th className="py-2.5 px-3 font-medium text-right">Wins</th>
                      <th className="py-2.5 px-3 font-medium text-right">Gross P&L</th>
                      <th className="py-2.5 px-3 font-medium text-right">Fees + GST</th>
                      <th className="py-2.5 px-3 font-medium text-right">TDS</th>
                      <th className="py-2.5 px-3 font-medium text-right">Net Profit</th>
                      <th className="py-2.5 px-4 font-medium text-right">Cumulative Net</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                    {rowsDesc.map((r) => (
                      <tr key={r.bucketKey} className="hover:bg-white/[0.045]">
                        <td className="py-2.5 px-4 font-sans font-medium text-[#F3F4F6]">
                          {r.displayLabel}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#D1D5DB]">{r.tradesCount}</td>
                        <td className="py-2.5 px-3 text-right text-emerald-400">{r.winsCount}</td>
                        <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                          {formatSignedInr(r.grossPnlInr)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                          {formatInr(r.feesGstInr)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                          {formatInr(r.tdsInr)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold ${
                            r.netPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {formatSignedInr(r.netPnlInr)}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-semibold ${
                            r.cumulativeNetInr >= 0 ? 'text-amber-300' : 'text-red-400'
                          }`}
                        >
                          {formatSignedInr(r.cumulativeNetInr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Direct Broker Daily Fill Activity */}
          {brokerConnected && brokerDailyFillSummary.length > 0 && (
            <section className="vision-glass rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-white/12">
                <h3 className="text-sm font-semibold text-[#F3F4F6]">
                  Direct {getBrokerDisplayName(activeBroker)} Daily Fill Activity
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                      <th className="py-2.5 px-4 font-medium">Date</th>
                      <th className="py-2.5 px-3 font-medium text-right">Buy Fills</th>
                      <th className="py-2.5 px-3 font-medium text-right">Sell Fills</th>
                      <th className="py-2.5 px-4 font-medium text-right">Total Exchange Fills</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                    {brokerDailyFillSummary.map((d) => (
                      <tr key={d.dateKey} className="hover:bg-white/[0.045]">
                        <td className="py-2.5 px-4 font-sans font-medium text-[#F3F4F6]">
                          {d.displayDate}
                        </td>
                        <td className="py-2.5 px-3 text-right text-emerald-400">{d.buys}</td>
                        <td className="py-2.5 px-3 text-right text-amber-300">{d.sells}</td>
                        <td className="py-2.5 px-4 text-right font-semibold text-[#F3F4F6]">
                          {d.totalFills}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
