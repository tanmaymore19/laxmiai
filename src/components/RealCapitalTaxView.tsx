import React, { useMemo, useState } from 'react';
import { Download, X } from 'lucide-react';
import { useTradingWorkspace } from '../context/TradingWorkspaceContext';
import { CapitalLedgerDoc } from '../types/trading';
import {
  formatInr,
  formatSignedInr,
  formatTimestamp,
} from '../utils/format';

export function RealCapitalTaxView() {
  const {
    positions,
    capitalEntries,
    scheduledInvestments,
    cancelScheduledInvestment,
  } = useTradingWorkspace();

  const [entryFilter, setEntryFilter] = useState<
    'ALL' | CapitalLedgerDoc['entryType']
  >('ALL');

  const filteredEntries = useMemo(() => {
    if (entryFilter === 'ALL') return capitalEntries;
    return capitalEntries.filter((e) => e.entryType === entryFilter);
  }, [capitalEntries, entryFilter]);

  // Real Indian Tax & Fee Summary across closed trades
  const taxSummary = useMemo(() => {
    let totalFeesGstInr = 0;
    let totalTds194SInr = 0;
    let positiveGrossGainsInr = 0;
    let netRealizedPnlInr = 0;

    for (const p of positions) {
      totalFeesGstInr += p.buyFeeGstInr + p.sellFeeGstInr;
      if (p.status === 'CLOSED') {
        totalTds194SInr += p.sellTdsInr;
        netRealizedPnlInr += p.netRealizedPnlInr;
        const grossDiff = p.quantity * (p.exitPriceInr - p.entryPriceInr);
        if (grossDiff > 0) {
          positiveGrossGainsInr += grossDiff;
        }
      }
    }

    const estVdaTax30PctInr = positiveGrossGainsInr * 0.3;
    return {
      totalFeesGstInr,
      totalTds194SInr,
      estVdaTax30PctInr,
      netRealizedPnlInr,
    };
  }, [positions]);

  const handleDownloadLedgerCsv = () => {
    const headers = [
      'Timestamp',
      'Entry_Type',
      'Pair',
      'Gross_INR',
      'Fee_GST_INR',
      'TDS_INR',
      'Net_INR',
      'Note',
    ];
    const rows = filteredEntries.map((e) =>
      [
        e.createdAt?.toDate?.()?.toISOString?.() || '',
        e.entryType,
        e.pair,
        e.grossAmountInr.toFixed(2),
        e.feeGstInr.toFixed(2),
        e.tdsInr.toFixed(2),
        e.netAmountInr.toFixed(2),
        `"${e.note.replace(/"/g, '""')}"`,
      ].join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laxmiai_capital_tax_ledger_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Section 1: Indian Crypto Fee, GST, TDS & VDA Tax Reconciliation */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F3F4F6]">
              Capital & Indian Tax Reconciliation Ledger
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Immutable append-only audit trail accounting for brokerage fees, 18% GST, Section 194S
              1% TDS (CoinDCX Spot), and Section 115BBH VDA estimates.
            </p>
          </div>
          <button
            type="button"
            disabled={filteredEntries.length === 0}
            onClick={handleDownloadLedgerCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-white/12 text-[#F3F4F6] hover:border-amber-400/60 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download Ledger CSV
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/10 font-mono tabular-nums">
          <div className="p-5 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Reconciled Net P&L</p>
            <p
              className={`text-lg font-semibold ${
                taxSummary.netRealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {formatSignedInr(taxSummary.netRealizedPnlInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Post-fee, GST & TDS</p>
          </div>

          <div className="p-5 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Exchange Fees + 18% GST</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">
              {formatInr(taxSummary.totalFeesGstInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Deducted on buy & sell</p>
          </div>

          <div className="p-5 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Sec 194S 1% TDS Deducted</p>
            <p className="text-lg font-semibold text-amber-300">
              {formatInr(taxSummary.totalTds194SInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">1% CoinDCX Spot · 0% Delta INR</p>
          </div>

          <div className="p-5 space-y-1">
            <p className="text-xs font-sans text-[#9CA3AF]">Est. Sec 115BBH 30% VDA Tax</p>
            <p className="text-lg font-semibold text-[#F3F4F6]">
              {formatInr(taxSummary.estVdaTax30PctInr)}
            </p>
            <p className="text-xs font-sans text-[#9CA3AF]">Estimated on profitable spot gains</p>
          </div>
        </div>
      </section>

      {/* Section 2: Scheduled Future-Date Investments History */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Scheduled Future-Date Investments
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Future capital additions scheduled on the Launchpad and automatically applied when due.
          </p>
        </div>

        {scheduledInvestments.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No future-date investments scheduled yet. You can schedule an optional future top-up on
            the Launchpad anytime.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Scheduled Date</th>
                  <th className="py-2.5 px-3 font-medium text-right">Extra Amount</th>
                  <th className="py-2.5 px-3 font-medium">Mode</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Note / Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {scheduledInvestments.map((item) => (
                  <tr key={item.id} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 text-[#F3F4F6] whitespace-nowrap">
                      {item.scheduledDateLabel}
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-amber-300">
                      +{formatInr(item.extraAmountInr, 0)}
                    </td>
                    <td className="py-2.5 px-3 font-sans text-[#D1D5DB]">
                      {item.executionMode}
                    </td>
                    <td
                      className={`py-2.5 px-3 font-semibold ${
                        item.status === 'APPLIED'
                          ? 'text-emerald-400'
                          : item.status === 'PENDING'
                            ? 'text-amber-300'
                            : 'text-[#9CA3AF]'
                      }`}
                    >
                      {item.status}
                    </td>
                    <td className="py-2.5 px-4 font-sans text-[#9CA3AF] flex items-center justify-between gap-3">
                      <span>{item.note}</span>
                      {item.status === 'PENDING' && (
                        <button
                          type="button"
                          onClick={() => void cancelScheduledInvestment(item.id)}
                          className="inline-flex items-center gap-1 text-xs text-red-400 hover:underline whitespace-nowrap cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 3: Immutable Capital Ledger Entries */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Immutable Capital Ledger Entries
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Append-only record of every allocation, buy outflow, and reconciled sell inflow.
            </p>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 vision-input rounded-lg">
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'ALLOCATION', label: 'Allocations' },
                { id: 'SPOT_BUY', label: 'Buys' },
                { id: 'RECONCILED_SELL', label: 'Reconciled Sells' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setEntryFilter(f.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  entryFilter === f.id
                    ? 'bg-white/[0.11] text-[#F3F4F6]'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filteredEntries.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No capital ledger entries recorded for "{entryFilter}" yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Time</th>
                  <th className="py-2.5 px-3 font-medium">Type</th>
                  <th className="py-2.5 px-3 font-medium">Pair</th>
                  <th className="py-2.5 px-3 font-medium text-right">Gross (₹)</th>
                  <th className="py-2.5 px-3 font-medium text-right">Fee + GST</th>
                  <th className="py-2.5 px-3 font-medium text-right">TDS</th>
                  <th className="py-2.5 px-3 font-medium text-right">Net Impact</th>
                  <th className="py-2.5 px-4 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {filteredEntries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                      {formatTimestamp(entry.createdAt)}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#F3F4F6]">
                      {entry.entryType}
                    </td>
                    <td className="py-2.5 px-3 text-[#D1D5DB]">{entry.pair}</td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatInr(entry.grossAmountInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                      {formatInr(entry.feeGstInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                      {formatInr(entry.tdsInr)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${
                        entry.netAmountInr >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {formatSignedInr(entry.netAmountInr)}
                    </td>
                    <td className="py-2.5 px-4 font-sans text-[#9CA3AF] max-w-[260px] truncate">
                      {entry.note}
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
