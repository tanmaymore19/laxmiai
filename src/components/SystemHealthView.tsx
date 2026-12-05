import React, { useEffect, useState } from 'react';
import { Activity, ArrowUpCircle, Cpu, Gauge, KeyRound, Layers, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import {
  getBrokerDisplayName,
  useTradingWorkspace,
} from '../context/TradingWorkspaceContext';
import { formatInr } from '../utils/format';

export function SystemHealthView() {
  const {
    systemHealth,
    loadingHealth,
    reconciling,
    refreshSystemHealth,
    runReconciliation,
    brokerConnected,
  } = useTradingWorkspace();

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    void refreshSystemHealth(false);
  }, [refreshSystemHealth]);

  const geminiPool = systemHealth?.dualAi?.geminiPool;
  const hasActiveCountdown = Boolean(
    geminiPool?.nextRecoveryAt ||
      geminiPool?.keys.some((k) => k.cooldownUntil && k.cooldownUntil > Date.now()) ||
      systemHealth?.dualAi?.google.quotaExhaustedUntil ||
      systemHealth?.dualAi?.nvidia.quotaExhaustedUntil
  );

  useEffect(() => {
    if (!hasActiveCountdown) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasActiveCountdown]);

  const statusColor = (status: string) => {
    if (status === 'Operational' || status === 'MATCHED') return 'text-emerald-400';
    if (status === 'Offline' || status === 'WARNING') return 'text-red-400';
    return 'text-amber-300';
  };

  const badgeColor = (healthState?: string, status?: string) => {
    if (healthState === 'ACTIVE' || status === 'Operational' || status === 'MATCHED') {
      return 'text-emerald-400 bg-emerald-500/12 border-emerald-400/30';
    }
    if (healthState === 'QUOTA_EXHAUSTED') {
      return 'text-amber-300 bg-amber-500/12 border-amber-400/30';
    }
    if (healthState === 'ERROR' || status === 'Offline' || status === 'WARNING') {
      return 'text-rose-400 bg-rose-500/12 border-rose-400/30';
    }
    return 'text-amber-300 bg-white/[0.06] border-white/15';
  };

  const keySlotBadgeClass = (status: string) => {
    if (status === 'Active') return 'text-emerald-400 bg-emerald-500/15 border-emerald-400/35';
    if (status === 'Ready') return 'text-sky-300 bg-sky-500/12 border-sky-400/30';
    if (status === 'Cooldown / Limit Reached') return 'text-amber-300 bg-amber-500/12 border-amber-400/30';
    if (status === 'Auth Error') return 'text-rose-400 bg-rose-500/12 border-rose-400/30';
    return 'text-white/45 bg-white/[0.04] border-white/10';
  };

  const tierBadgeClass = (status: string) => {
    if (status === 'Active') return 'text-emerald-400 bg-emerald-500/15 border-emerald-400/35';
    if (status === 'Ready') return 'text-sky-300 bg-sky-500/12 border-sky-400/30';
    if (status === 'Cooldown') return 'text-amber-300 bg-amber-500/12 border-amber-400/30';
    return 'text-white/45 bg-white/[0.04] border-white/10';
  };

  const dualAi = systemHealth?.dualAi;
  const dualAiEngines = dualAi ? [dualAi.nvidia, dualAi.google] : [];
  const tokenSpeed = systemHealth?.tokenSpeedMonitor;

  const routingToneClass =
    dualAi?.routingMode === 'DUAL_AI_ACTIVE'
      ? 'text-emerald-400 border-emerald-400/30 bg-emerald-500/10'
      : dualAi?.routingMode === 'BOTH_UNAVAILABLE'
        ? 'text-rose-400 border-rose-400/30 bg-rose-500/10'
        : 'text-amber-300 border-amber-400/30 bg-amber-500/10';

  const formatCooldownRemaining = (untilMs: number | null, prefix = 'Auto-probe in') => {
    if (!untilMs) return null;
    const diffSec = Math.max(0, Math.round((untilMs - nowMs) / 1000));
    if (diffSec <= 0) return 'Ready to promote';
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return mins > 0 ? `${prefix} ${mins}m ${secs}s` : `${prefix} ${secs}s`;
  };

  return (
    <div className="space-y-6">
      {/* Dual-AI Routing Mode & Independent Quota / Failover Status */}
      {dualAi && dualAiEngines.length > 0 && (
        <section className="space-y-4">
          {/* Current Routing Mode Strip */}
          <div className="vision-glass rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs font-medium text-white/60 uppercase tracking-wider">
                  Current Routing Mode
                </span>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-mono font-semibold border ${routingToneClass}`}
                >
                  {dualAi.routingLabel}
                </span>
              </div>
              <p className="text-xs text-white/75 leading-relaxed">
                Active Engine Path:{' '}
                <strong className="text-white font-semibold">{dualAi.activeProviderLabel}</strong>
                {dualAi.failoverReason ? ` — ${dualAi.failoverReason}` : ''}
              </p>
            </div>

            <div className="text-left sm:text-right shrink-0">
              <span className="text-[11px] font-mono text-white/50 block">
                Trade Entry Guard
              </span>
              <span
                className={`text-xs font-mono font-semibold ${
                  dualAi.entriesPausedByAiOutage ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {dualAi.entriesPausedByAiOutage
                  ? 'New Entries Paused (Both Unavailable)'
                  : '100% Continuous Execution'}
              </span>
            </div>
          </div>

          {/* Independent Engine Cards: NVIDIA AI & Google Gemini */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {dualAiEngines.map((engine) => {
              const cooldownText = formatCooldownRemaining(engine.quotaExhaustedUntil);
              return (
                <div
                  key={engine.provider}
                  className="vision-glass rounded-2xl p-5 flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-white/[0.06] border border-white/12 flex items-center justify-center shrink-0">
                        {engine.provider === 'nvidia' ? (
                          <Cpu className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Sparkles className="w-4 h-4 text-amber-300" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-sm font-semibold text-white truncate">{engine.label}</h4>
                        <p className="text-[11px] font-mono text-white/55 truncate">
                          {engine.activeModel}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0 space-y-1">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border ${badgeColor(
                          engine.healthState,
                          engine.status
                        )}`}
                      >
                        {engine.statusBadge || engine.status}
                      </span>
                      <p className="text-[11px] font-mono text-white/50 tabular-nums">
                        {engine.latencyMs !== null ? `${engine.latencyMs} ms` : 'Not probed'}
                        {' · '}
                        {engine.requestsServed ?? 0} req
                        {(engine.failoverCount ?? 0) > 0 ? ` · ${engine.failoverCount} failovers` : ''}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs text-white/65 leading-relaxed">{engine.role}</p>

                  <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-white/50 font-mono">
                      Backend Secret:{' '}
                      <strong className={engine.configured ? 'text-emerald-400' : 'text-rose-400'}>
                        {engine.configured ? 'Configured (Server-Only)' : 'Missing Secret'}
                      </strong>
                    </span>
                    <span className="text-white/45 font-mono tabular-nums">
                      {cooldownText
                        ? cooldownText
                        : engine.lastSuccessAt
                          ? `Verified ${new Date(engine.lastSuccessAt).toLocaleTimeString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })} IST`
                          : engine.lastError
                            ? 'Failover Triggered'
                            : 'Pending Live Probe'}
                    </span>
                  </div>

                  {engine.lastError && (
                    <div className="space-y-1">
                      <p
                        className="text-[11px] text-amber-300/90 leading-snug line-clamp-2"
                        title={engine.lastError}
                      >
                        {engine.lastError}
                      </p>
                      {engine.provider === 'nvidia' && /\b401\b|unauthorized/i.test(engine.lastError) && (
                        <p className="text-[11px] text-white/60 leading-snug">
                          Tip: Generate a fresh key on build.nvidia.com, update{' '}
                          <span className="font-mono text-white/80">NVIDIA_API_KEY</span> in{' '}
                          <strong className="text-white/80">Settings &gt; Secrets</strong> (or Cloud Secret Manager), then click{' '}
                          <strong className="text-white/80">Check Health</strong>.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 5-Key Gemini Pool, 3-Tier Model Cascade & Live Auto-Recovery */}
          {geminiPool && (
            <div className="vision-glass rounded-2xl p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KeyRound className="w-4 h-4 text-amber-300" />
                    <h4 className="text-sm font-semibold text-white">
                      Gemini 5-Key Pool &amp; 3-Tier Model Cascade
                    </h4>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border text-emerald-400 bg-emerald-500/12 border-emerald-400/30">
                      {geminiPool.activeKeyLabel}
                    </span>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border text-sky-300 bg-sky-500/12 border-sky-400/30">
                      {geminiPool.activeTierLabel} · {geminiPool.activeModel}
                    </span>
                  </div>
                  <p className="text-xs text-white/60">
                    Rotates Key 1 → Key 5 instantly on 429 limits, steps down Tier 1 → Tier 2 → Tier 3 if all keys cool down, and auto-promotes back to Tier 1 Primary.
                  </p>
                </div>

                {/* Live Auto-Recovery Status / Countdown */}
                <div className="text-left md:text-right shrink-0">
                  <span className="text-[11px] font-mono text-white/50 flex items-center md:justify-end gap-1">
                    <ArrowUpCircle className="w-3.5 h-3.5 text-amber-300" />
                    Auto-Recovery Status
                  </span>
                  {geminiPool.isDowngraded ? (
                    <div className="space-y-0.5">
                      <span className="text-xs font-mono font-semibold text-amber-300 tabular-nums block">
                        {formatCooldownRemaining(geminiPool.nextRecoveryAt, 'Promoting in') ||
                          'Probing higher tier on next call'}
                      </span>
                      {geminiPool.recoveryTargetLabel && (
                        <span className="text-[11px] font-mono text-white/55 block">
                          Target: {geminiPool.recoveryTargetLabel}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs font-mono font-semibold text-emerald-400 block">
                      {geminiPool.configuredKeysCount > 0
                        ? 'Optimal · Tier 1 Primary Active'
                        : 'Configure GEMINI_KEY_1..5 in Secrets'}
                    </span>
                  )}
                </div>
              </div>

              {/* 3-Tier Model Priority Ladder */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono text-white/55 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-white/60" />
                    Model Priority Ladder (Top-to-Bottom Cascade)
                  </span>
                  <span>{geminiPool.configuredKeysCount} / 5 Pool Keys Configured</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {geminiPool.tiers.map((tierItem) => (
                    <div
                      key={tierItem.tier}
                      className="rounded-xl bg-white/[0.03] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          {tierItem.label}
                        </p>
                        <p className="text-[11px] font-mono text-white/55 truncate">
                          {tierItem.model}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold border ${tierBadgeClass(
                            tierItem.status
                          )}`}
                        >
                          {tierItem.status}
                        </span>
                        <p className="text-[10px] font-mono text-white/45 mt-0.5 tabular-nums">
                          {tierItem.earliestCooldownUntil
                            ? formatCooldownRemaining(tierItem.earliestCooldownUntil, 'Reset')
                            : `${tierItem.availableKeysCount}/${tierItem.configuredKeysCount} keys ready`}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 5-Key Pool Status Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                {geminiPool.keys.map((keyItem) => {
                  const keyCdText = formatCooldownRemaining(keyItem.cooldownUntil, 'Reset');
                  return (
                    <div
                      key={keyItem.slot}
                      className={`rounded-xl border px-3 py-2.5 space-y-1.5 ${
                        keyItem.status === 'Active'
                          ? 'bg-emerald-500/[0.07] border-emerald-400/30'
                          : 'bg-white/[0.025] border-white/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-mono font-semibold text-white">
                          Key {keyItem.slot}
                        </span>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border truncate max-w-[130px] ${keySlotBadgeClass(
                            keyItem.status
                          )}`}
                          title={keyItem.status}
                        >
                          {keyItem.status}
                        </span>
                      </div>
                      <p className="text-[10px] font-mono text-white/50 truncate" title={keyItem.envName}>
                        {keyItem.envName}
                      </p>
                      <div className="flex items-center justify-between text-[10px] font-mono text-white/55 tabular-nums">
                        <span>{keyItem.requestsServed} req</span>
                        <span>
                          {keyItem.failoverCount > 0 ? `${keyItem.failoverCount} rot` : '0 rot'}
                        </span>
                      </div>
                      {keyCdText && (
                        <p className="text-[10px] font-mono text-amber-300/90 tabular-nums truncate">
                          {keyCdText}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {geminiPool.lastRecoveryEvent && (
                <p className="text-[11px] font-mono text-emerald-400/90 pt-1">
                  Last Auto-Recovery: {geminiPool.lastRecoveryEvent}
                  {geminiPool.lastRecoveryAt
                    ? ` (${new Date(geminiPool.lastRecoveryAt).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })} IST)`
                    : ''}
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Token & Speed Monitor */}
      {tokenSpeed && (
        <section className="vision-glass rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
                <Gauge className="w-4 h-4 text-emerald-400" />
                Token &amp; Speed Monitor
              </h3>
              <p className="text-xs text-[#9CA3AF] mt-0.5">
                2-step lean pipeline: Step 1 deterministic Playbook filter (0 tokens, &lt;50ms) &rarr; Step 2 compact AI confirmation (&le;{tokenSpeed.maxTokensCap} output tokens, 4m verdict cache). Heavy learning runs strictly offline.
              </p>
            </div>
            <div className="text-left sm:text-right text-[11px] font-mono text-white/60 tabular-nums shrink-0">
              <span>IST Day {tokenSpeed.dateKeyIst}</span>
              <span className="mx-1.5 text-white/25">&middot;</span>
              <span className="text-emerald-400 font-semibold">
                Playbook v{tokenSpeed.playbookVersion}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-white/10">
            <div className="p-4 space-y-1">
              <p className="text-xs text-[#9CA3AF]">Step 1 Code Filter</p>
              <p className="text-lg font-mono font-semibold text-emerald-400 tabular-nums">
                {tokenSpeed.avgFilterLatencyMs > 0
                  ? `${tokenSpeed.avgFilterLatencyMs} ms`
                  : '< 5 ms'}
              </p>
              <p className="text-[11px] font-mono text-white/50 tabular-nums">
                0 tokens &middot; deterministic Playbook
              </p>
            </div>

            <div className="p-4 space-y-1">
              <p className="text-xs text-[#9CA3AF]">Step 2 Compact AI Gate</p>
              <p className="text-lg font-mono font-semibold text-[#F3F4F6] tabular-nums">
                {tokenSpeed.avgAiConfirmLatencyMs > 0
                  ? `${tokenSpeed.avgAiConfirmLatencyMs} ms`
                  : 'Standby'}
              </p>
              <p className="text-[11px] font-mono text-white/50 tabular-nums">
                {tokenSpeed.liveConfirmCalls} calls &middot;{' '}
                {tokenSpeed.avgTokensPerLiveConfirm > 0
                  ? `${tokenSpeed.avgTokensPerLiveConfirm} tok/call`
                  : `cap ${tokenSpeed.maxTokensCap} tok`}
              </p>
            </div>

            <div className="p-4 space-y-1">
              <p className="text-xs text-[#9CA3AF]">Order Dispatch Speed</p>
              <p className="text-lg font-mono font-semibold text-amber-300 tabular-nums">
                {tokenSpeed.avgOrderDispatchMs > 0
                  ? `${tokenSpeed.avgOrderDispatchMs} ms`
                  : 'Ready'}
              </p>
              <p className="text-[11px] font-mono text-white/50 tabular-nums">
                {tokenSpeed.lastExecutionLatencyMs !== null
                  ? `Last fill ${tokenSpeed.lastExecutionLatencyMs} ms`
                  : 'Instant fire on APPROVE'}
              </p>
            </div>

            <div className="p-4 space-y-1">
              <p className="text-xs text-[#9CA3AF]">Daily AI Token Usage</p>
              <p className="text-lg font-mono font-semibold text-[#F3F4F6] tabular-nums">
                {tokenSpeed.dailyTotalTokens.toLocaleString('en-IN')}
              </p>
              <p className="text-[11px] font-mono text-emerald-400/90 tabular-nums">
                {tokenSpeed.verdictCacheHits} cache hits &middot; ~
                {tokenSpeed.estimatedTokensSaved.toLocaleString('en-IN')} saved
              </p>
            </div>
          </div>

          <div className="px-6 py-3 border-t border-white/10 bg-white/[0.025] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-white/60 tabular-nums">
            <span className="truncate max-w-full">
              <strong className="text-white/85 font-semibold">Active Playbook Rules:</strong>{' '}
              {tokenSpeed.playbookSummary}
            </span>
            <span className="shrink-0 text-white/50">
              In {tokenSpeed.dailyPromptTokens.toLocaleString('en-IN')} / Out{' '}
              {tokenSpeed.dailyCompletionTokens.toLocaleString('en-IN')} &middot; Offline{' '}
              {tokenSpeed.offlineLearningCalls} &middot; Chat {tokenSpeed.chatCalls}
              {tokenSpeed.playbookCompiledAtMs > 0
                ? ` · Compiled ${new Date(tokenSpeed.playbookCompiledAtMs).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                  })} IST`
                : ''}
            </span>
          </div>
        </section>
      )}

      {/* Service Status Matrix */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F3F4F6] flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-300" />
              Infrastructure & API Health Monitor
            </h3>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Zero token waste: deterministic Playbook filtering runs locally (&lt;50ms, 0 tokens); fast AI confirmation fires only for passing setups or explicit Check Health / Chat actions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loadingHealth}
              onClick={() => void refreshSystemHealth(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/12 text-[#F3F4F6] hover:border-amber-400/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
              {loadingHealth ? 'Probing Live...' : 'Check Health'}
            </button>

            <button
              type="button"
              disabled={reconciling || !brokerConnected}
              onClick={() => void runReconciliation()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {reconciling ? 'Reconciling...' : 'Reconcile Broker Now'}
            </button>
          </div>
        </div>

        {!systemHealth ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            Probing NVIDIA AI, Google Gemini, backend, and broker services...
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            <div className="px-6 py-3 bg-white/[0.03] flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="text-[#9CA3AF]">
                Overall System:{' '}
                <strong className={statusColor(systemHealth.overallStatus)}>
                  {systemHealth.overallStatus}
                </strong>
                {' · '}
                Stale Market Data Guard:{' '}
                <strong
                  className={
                    systemHealth.staleDataGuardActive ? 'text-red-400' : 'text-emerald-400'
                  }
                >
                  {systemHealth.staleDataGuardActive
                    ? 'PAUSED (Stale Feed > 45s)'
                    : 'Fresh Market Feed'}
                </strong>
              </span>
              <span className="font-mono text-[#9CA3AF] tabular-nums">
                Checked{' '}
                {new Date(systemHealth.checkedAt).toLocaleTimeString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}{' '}
                IST
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                    <th className="py-2.5 px-4 font-medium">Component</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Latency</th>
                    <th className="py-2.5 px-4 font-medium">Live Diagnostic Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10">
                  {systemHealth.services.map((svc) => (
                    <tr key={svc.name} className="hover:bg-white/[0.045]">
                      <td className="py-2.5 px-4 font-semibold text-[#F3F4F6] whitespace-nowrap">
                        {svc.name}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${statusColor(
                          svc.status
                        )}`}
                      >
                        {svc.status}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#9CA3AF] tabular-nums whitespace-nowrap">
                        {svc.latencyMs !== null ? `${svc.latencyMs} ms` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-[#D1D5DB]">{svc.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Broker-vs-App Balance & Order Reconciliation Logs */}
      <section className="vision-glass rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-white/12">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Broker-vs-App Balance & Order Reconciliation Logs
          </h3>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Verifies live exchange available funds and open positions against LaxmiAI’s tracked
            session state to prevent drift or orphaned orders.
          </p>
        </div>

        {!systemHealth || systemHealth.reconciliationLogs.length === 0 ? (
          <div className="p-6 text-xs text-[#9CA3AF]">
            No reconciliation entries recorded yet. Connect a broker and click &ldquo;Reconcile
            Broker Now&rdquo; to audit balance & position alignment.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[#9CA3AF] border-b border-white/12 bg-white/[0.03]">
                  <th className="py-2.5 px-4 font-medium">Time (IST)</th>
                  <th className="py-2.5 px-3 font-medium">Broker</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Broker Free ₹</th>
                  <th className="py-2.5 px-3 font-medium text-right">App Cap ₹</th>
                  <th className="py-2.5 px-3 font-medium text-right">Open Pos (Brk/App)</th>
                  <th className="py-2.5 px-4 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono tabular-nums">
                {systemHealth.reconciliationLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-white/[0.045]">
                    <td className="py-2.5 px-4 text-[#9CA3AF] whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                    <td className="py-2.5 px-3 font-sans text-[#D1D5DB] whitespace-nowrap">
                      {getBrokerDisplayName(log.broker)}
                    </td>
                    <td className={`py-2.5 px-3 font-semibold ${statusColor(log.status)}`}>
                      {log.status}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#F3F4F6]">
                      {formatInr(log.brokerAvailableInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#D1D5DB]">
                      {formatInr(log.appTrackedCapitalInr)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#9CA3AF]">
                      {log.openBrokerPositions} / {log.openAppPositions}
                    </td>
                    <td className="py-2.5 px-4 font-sans text-[#9CA3AF]">{log.summary}</td>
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
