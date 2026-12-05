import { Timestamp } from 'firebase/firestore';
import {
  AiDynamicRiskProfile,
  ExecutionMode,
  LiveQuantitativeSignal,
  RiskParameters,
  StrategyArchetype,
} from '../engine/riskEngine';

export type BrokerProvider = 'coindcx' | 'delta_india';

export type TradeDirection = 'LONG' | 'SHORT';

export type EngineLifecycleStatus =
  | 'Initializing'
  | 'Researching'
  | 'Analysing'
  | 'Monitoring'
  | 'Trading Active'
  | 'Target Reached'
  | 'Paused'
  | 'Stopped'
  | 'Error';

export type FeatureModalId =
  | 'broker'
  | 'future_schedule'
  | 'ai_activity'
  | 'portfolio_positions'
  | 'trade_history'
  | 'strategy_library'
  | 'backtest_paper'
  | 'market_intelligence'
  | 'analytics_reports'
  | 'system_health'
  | 'ai_chat';

export type AppPage = 'home' | 'features';

export type AppSection =
  | 'home'
  | 'positions'
  | 'daily_report'
  | 'ai_center'
  | 'strategy_lab'
  | 'risk_center'
  | 'capital_ledger';

export interface OutboundIpMeta {
  ip: string | null;
  isStaticConfigured: boolean;
  egressMode: string;
}

export interface EncryptedBrokerEnvelope {
  broker: BrokerProvider;
  ivHex: string;
  authTagHex: string;
  cipherHex: string;
  maskedKey: string;
}

export interface BrokerTestResult {
  ok: boolean;
  broker: BrokerProvider;
  latencyMs?: number;
  accountHolder?: string;
  inrAvailable?: number;
  totalPortfolioInr?: number;
  openPositionsCount?: number;
  message: string;
}

export interface MarketTicker {
  pair: string;
  base: string;
  name: string;
  broker: BrokerProvider;
  lastPriceInr: number;
  bidInr: number;
  askInr: number;
  high24hInr: number;
  low24hInr: number;
  change24hPct: number;
  volume24hInr: number;
  nativePrice?: number;
  quoteCurrency?: 'INR' | 'USD';
}

export interface WalletHoldingItem {
  currency: string;
  available: number;
  locked: number;
  total: number;
  estValueInr: number;
}

export interface BrokerOpenPositionItem {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  size: number;
  entryPrice: number;
  markPrice: number;
  quoteCurrency: 'INR' | 'USD';
  marginInr: number;
  unrealizedPnlInr: number;
}

export interface RealTradeFillItem {
  id: string;
  orderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  quoteCurrency: 'INR' | 'USD';
  feeAmount: number;
  timestamp: number;
}

export interface SavedBrokerSummary {
  broker: BrokerProvider;
  label: string;
  hasSavedCreds: boolean;
  source: 'session_vault' | 'env_secret' | 'none';
  maskedKey: string;
  isActive: boolean;
  verified: boolean;
  supportedMarkets: string[];
  permissions: string[];
  healthStatus: 'Healthy' | 'Degraded' | 'Disconnected';
  lastVerifiedAt: number | null;
  lastBalanceInr?: number | null;
}

export interface AutoStrategyRanking {
  pair: string;
  archetype: StrategyArchetype;
  title: string;
  category: 'MOST_USED_INSTITUTIONAL' | 'LAXMIAI_PROPRIETARY';
  timeframe: '15m';
  netWinRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalNetPnlInr: number;
  tradesCount: number;
  equityCurve: { time: number; equityInr: number }[];
  entryRule: string;
  exitRule: string;
}

export interface RiskConfigDoc extends RiskParameters {
  userId: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface TradingSessionDoc {
  id: string;
  userId: string;
  name: string;
  allocatedCapitalInr: number;
  availableCashInr: number;
  netProfitTargetInr: number;
  confirmedNetPnlInr: number;
  totalFeesGstInr: number;
  totalTdsInr: number;
  tradesCount: number;
  winsCount: number;
  mode: 'PAPER' | 'LIVE_SPOT';
  status: 'ACTIVE' | 'PAUSED' | 'TARGET_REACHED' | 'CLOSED';
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SpotPositionDoc {
  id: string;
  userId: string;
  sessionId: string;
  pair: string;
  direction?: TradeDirection;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  buyFeeGstInr: number;
  stopLossInr: number;
  targetPriceInr: number;
  exitPriceInr: number;
  sellFeeGstInr: number;
  sellTdsInr: number;
  netRealizedPnlInr: number;
  status: 'OPEN' | 'CLOSED';
  strategyTag: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface CapitalLedgerDoc {
  id: string;
  userId: string;
  sessionId: string;
  entryType: 'ALLOCATION' | 'SPOT_BUY' | 'RECONCILED_SELL';
  pair: string;
  grossAmountInr: number;
  feeGstInr: number;
  tdsInr: number;
  netAmountInr: number;
  note: string;
  createdAt?: Timestamp | null;
}

export interface ScheduledInvestmentDoc {
  id: string;
  userId: string;
  extraAmountInr: number;
  profitTargetInr?: number;
  broker?: BrokerProvider;
  scheduledForMs: number;
  scheduledDateLabel: string;
  executionMode: ExecutionMode;
  status: 'PENDING' | 'APPLIED' | 'CANCELLED';
  note: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface ActiveAutoPosition {
  positionId: string;
  brokerOrderId: string;
  broker: BrokerProvider;
  pair: string;
  direction?: TradeDirection;
  marketType?: 'SPOT' | 'FUTURES' | 'OPTIONS';
  productId?: number;
  lots?: number;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  buyFeeGstInr: number;
  stopLossInr: number;
  initialStopLossInr?: number;
  trailingStopActive?: boolean;
  targetPriceInr: number;
  strategyUsed: string;
  confluenceScore: number;
  openedAt: number;
}

export interface AiDecisionLogEntry {
  id: string;
  timestamp: number;
  stage?: 'RESEARCH' | 'INTELLIGENCE' | 'STRATEGY' | 'RISK' | 'EXECUTION' | 'EXIT' | 'SYSTEM';
  regime: string;
  pair: string;
  direction?: TradeDirection;
  strategy: string;
  confluenceScore: number;
  decision: string;
  reason: string;
  patternMatchTag?: string;
  patternConfidenceDelta?: number;
  triggerDispatchMs?: number;
  executionLatencyMs?: number;
}

export interface ReconciliationLogEntry {
  id: string;
  timestamp: number;
  broker: BrokerProvider;
  status: 'MATCHED' | 'ADJUSTED' | 'WARNING';
  brokerAvailableInr: number;
  appTrackedCapitalInr: number;
  openBrokerPositions: number;
  openAppPositions: number;
  summary: string;
}

export interface PaperOpenPosition {
  id: string;
  pair: string;
  direction?: TradeDirection;
  strategy: string;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  stopLossInr: number;
  targetPriceInr: number;
  openedAt: number;
  currentPriceInr: number;
  unrealizedPnlInr: number;
}

export interface PaperClosedTrade {
  id: string;
  pair: string;
  direction?: TradeDirection;
  strategy: string;
  entryPriceInr: number;
  exitPriceInr: number;
  quantity: number;
  feesInr: number;
  netPnlInr: number;
  exitReason: string;
  closedAt: number;
}

export interface PaperTradingState {
  enabled: boolean;
  broker: BrokerProvider;
  virtualCapitalInr: number;
  virtualCashInr: number;
  realizedNetPnlInr: number;
  tradesCount: number;
  winsCount: number;
  lastEvaluatedAt: number | null;
  statusNote: string;
  openPosition: PaperOpenPosition | null;
  closedTrades: PaperClosedTrade[];
}

export interface MarketIntelligenceAsset {
  pair: string;
  name: string;
  lastPriceInr: number;
  change24hPct: number;
  rsi14: number;
  macdHist: number;
  ema9: number;
  ema21: number;
  ema50: number;
  vwap: number;
  atrPct: number;
  volumeRatio: number;
  spreadPct: number;
  orderBookBias: 'Buy Pressure' | 'Balanced' | 'Sell Pressure';
  trendLabel: 'Bullish' | 'Neutral' | 'Bearish';
  confluenceScore: number;
  signalReady: boolean;
}

export interface MarketNewsHeadline {
  id: string;
  title: string;
  sentiment: 'Bullish' | 'Neutral' | 'Cautious';
  impact: 'High' | 'Medium' | 'Low';
  summary: string;
  timestamp: number;
}

export interface InternetStrategyItem {
  name: string;
  directionBias: 'LONG' | 'SHORT' | 'BIDIRECTIONAL';
  expectedWinRate: string;
  regimeFit: string;
  confirmationRules: string;
}

export interface DiscardedStrategyItem {
  name: string;
  reasonDiscarded: string;
}

export interface InternetSourceLink {
  title: string;
  uri: string;
}

export interface LiveInternetResearchBrief {
  updatedAt: number;
  providerLabel: string;
  macroBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'DEFENSIVE';
  marketSummary: string;
  keyCatalysts: string[];
  adoptedStrategies: InternetStrategyItem[];
  discardedNoise: DiscardedStrategyItem[];
  sources: InternetSourceLink[];
}

export interface MarketIntelligencePayload {
  updatedAt: number;
  broker: BrokerProvider;
  overallSentiment: 'Bullish' | 'Neutral' | 'Cautious' | 'Risk-Off';
  sentimentScore: number;
  aiSummary: string;
  assets: MarketIntelligenceAsset[];
  headlines: MarketNewsHeadline[];
  liveInternetResearch?: LiveInternetResearchBrief | null;
}

export interface SystemHealthServiceStatus {
  name: string;
  status: 'Operational' | 'Degraded' | 'Offline' | 'Standby';
  latencyMs: number | null;
  detail: string;
  checkedAt: number;
}

export type AiProviderHealthState = 'ACTIVE' | 'QUOTA_EXHAUSTED' | 'ERROR' | 'UNCONFIGURED';

export type DualAiRoutingMode =
  | 'DUAL_AI_ACTIVE'
  | 'SINGLE_AI_FAILOVER_NVIDIA'
  | 'SINGLE_AI_FAILOVER_GEMINI'
  | 'BOTH_UNAVAILABLE';

export interface DualAiEngineHealthItem {
  provider: 'nvidia' | 'google';
  label: string;
  configured: boolean;
  status: 'Operational' | 'Degraded' | 'Offline' | 'Standby';
  healthState: AiProviderHealthState;
  statusBadge: string;
  activeModel: string;
  role: string;
  latencyMs: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  quotaExhaustedUntil: number | null;
  requestsServed: number;
  failoverCount: number;
}

export interface DualAiRoutingSummary {
  routingMode: DualAiRoutingMode;
  routingLabel: string;
  activeProviderLabel: string;
  entriesPausedByAiOutage: boolean;
  failoverReason: string | null;
  nvidiaBadge: string;
  geminiBadge: string;
}

export type GeminiPoolKeyBadgeState =
  | 'Active'
  | 'Ready'
  | 'Cooldown / Limit Reached'
  | 'Auth Error'
  | 'Not Configured';

export interface GeminiPoolKeyStatus {
  slot: number;
  label: string;
  envName: string;
  configured: boolean;
  status: GeminiPoolKeyBadgeState;
  activeTier: 1 | 2 | 3 | null;
  cooldownUntil: number | null;
  cooldownReason: string | null;
  requestsServed: number;
  failoverCount: number;
  lastError: string | null;
}

export interface GeminiPoolTierStatus {
  tier: 1 | 2 | 3;
  label: string;
  model: string;
  status: 'Active' | 'Ready' | 'Cooldown' | 'Standby';
  availableKeysCount: number;
  configuredKeysCount: number;
  earliestCooldownUntil: number | null;
}

export interface GeminiPoolHealthSummary {
  configuredKeysCount: number;
  totalSlots: number;
  activeKeySlot: number;
  activeKeyLabel: string;
  activeTier: 1 | 2 | 3;
  activeTierLabel: string;
  activeModel: string;
  isDowngraded: boolean;
  nextRecoveryAt: number | null;
  recoveryTargetLabel: string | null;
  lastRecoveryEvent: string | null;
  lastRecoveryAt: number | null;
  tiers: GeminiPoolTierStatus[];
  keys: GeminiPoolKeyStatus[];
}

export interface TokenSpeedMonitorTelemetry {
  dateKeyIst: string;
  avgFilterLatencyMs: number;
  avgAiConfirmLatencyMs: number;
  avgOrderDispatchMs: number;
  lastExecutionLatencyMs: number | null;
  dailyTotalTokens: number;
  dailyPromptTokens: number;
  dailyCompletionTokens: number;
  liveConfirmCalls: number;
  liveConfirmTokens: number;
  avgTokensPerLiveConfirm: number;
  maxTokensCap: number;
  verdictCacheHits: number;
  estimatedTokensSaved: number;
  offlineLearningCalls: number;
  chatCalls: number;
  playbookVersion: number;
  playbookCompiledAtMs: number;
  playbookSummary: string;
}

export interface SystemHealthPayload {
  checkedAt: number;
  overallStatus: 'Operational' | 'Degraded';
  services: SystemHealthServiceStatus[];
  dualAi?: {
    routingMode: DualAiRoutingMode;
    routingLabel: string;
    activeProviderLabel: string;
    entriesPausedByAiOutage: boolean;
    failoverReason: string | null;
    nvidia: DualAiEngineHealthItem;
    google: DualAiEngineHealthItem;
    geminiPool?: GeminiPoolHealthSummary;
  };
  tokenSpeedMonitor?: TokenSpeedMonitorTelemetry;
  staleDataGuardActive: boolean;
  lastMarketDataAt: number | null;
  reconciliationLogs: ReconciliationLogEntry[];
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface PendingLedgerSyncEvent {
  eventId: string;
  kind: 'OPEN_BUY' | 'CLOSE_SELL';
  sessionId: string;
  positionId: string;
  pair: string;
  direction?: TradeDirection;
  quantity: number;
  entryPriceInr: number;
  grossBuyInr: number;
  buyFeeGstInr: number;
  stopLossInr: number;
  targetPriceInr: number;
  exitPriceInr: number;
  grossSellInr: number;
  sellFeeGstInr: number;
  sellTdsInr: number;
  netRealizedPnlInr: number;
  brokerOrderId: string;
  brokerLabel: string;
  strategyUsed: string;
  exitReason?: string;
  sessionTargetReached: boolean;
  timestamp: number;
}

export type MarketRegimeBucket = 'Trending' | 'Sideways' | 'High Volatility' | 'Breakout';

export type LearningOutcomeKind = 'COMPLETED_TRADE' | 'PAPER_TRADE' | 'REJECTED_SETUP';

export type EmaAlignmentState = 'BULLISH_STACK' | 'BEARISH_STACK' | 'NEUTRAL_FLAT';

export type LearnedPatternCategory = 'WINNING' | 'LOSING_TRAP';

export type LearnedPatternStatus = 'LIVE_PROMOTED' | 'OBSERVING';

export interface LearningSnapshotRecord {
  id: string;
  pair: string;
  broker: BrokerProvider;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  outcomeKind: LearningOutcomeKind;
  marketRegime: MarketRegimeBucket;
  strategyUsed: string;
  rsi14: number;
  macdHist: number;
  emaAlignment: EmaAlignmentState;
  volumeRatio: number;
  spreadPct: number;
  atrPct: number;
  confluenceScore: number;
  hourIst: number;
  timeBucketIst: string;
  entryQuality: string;
  holdDurationSec: number;
  feesInr: number;
  netPnlInr: number;
  maxDrawdownPct: number;
  exitReason: string;
  recordedAtMs: number;
}

export interface LearnedPatternRecord {
  id: string;
  signatureKey: string;
  category: LearnedPatternCategory;
  status: LearnedPatternStatus;
  promotedToLive: boolean;
  backtestVerified: boolean;
  title: string;
  summary: string;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS' | 'ALL';
  marketRegime: MarketRegimeBucket | 'ALL';
  pairFilter: string;
  timeBucketIst: string;
  sampleCount: number;
  liveTradesCount: number;
  paperTradesCount: number;
  winRatePct: number;
  avgNetPnlInr: number;
  totalNetPnlInr: number;
  avgMaxDrawdownPct: number;
  confidenceDelta: number;
  sizeMultiplier: number;
  aiProviderLabel: string;
  lastTrainedAtMs: number;
}

export interface LivePatternMatchEvaluation {
  matchType: 'WINNING_BOOST' | 'LOSING_TRAP' | 'OBSERVING' | 'NEUTRAL';
  matchedPatternId: string | null;
  matchedPatternTitle: string | null;
  confidenceDelta: number;
  sizeMultiplier: number;
  isLivePromoted: boolean;
  sampleCount: number;
  winRatePct: number;
  tagLabel: string;
  reason: string;
}

export type TradeReflectionRuleType = 'REWARD' | 'PENALTY';

export type TradeMistakeCategory =
  | 'PREMATURE_SHORTING'
  | 'LOW_VOLUME_FALSE_BREAKOUT'
  | 'COUNTER_BTC_TREND'
  | 'SIDEWAYS_CHOP_WHIPSAW'
  | 'OVEREXTENDED_CHASE'
  | 'POOR_RISK_REWARD'
  | 'RESISTANCE_REJECTION_LOSS'
  | 'GENERAL_STOP_OUT'
  | 'PROVEN_TREND_CONTINUATION'
  | 'HIGH_VOLUME_BREAKOUT'
  | 'VWAP_PULLBACK_WIN'
  | 'CONFIRMED_BEARISH_BREAKDOWN'
  | 'EARLY_PROFIT_LOCK_WIN';

export type BtcMacroTrendState = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface TradeReflectionRule {
  id: string;
  signatureKey: string;
  ruleType: TradeReflectionRuleType;
  mistakeCategory: TradeMistakeCategory;
  direction: TradeDirection;
  pair: string;
  baseAsset: string;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  marketRegime: MarketRegimeBucket;
  strategyUsed: string;
  btcTrendAtEntry: BtcMacroTrendState;
  rsiAtEntry: number;
  volumeRatioAtEntry: number;
  trustWeightDelta: number;
  occurrences: number;
  avgNetPnlInr: number;
  lastNetPnlInr: number;
  diagnosis: string;
  exitReason: string;
  activeBlockUntilMs: number;
  recordedAtMs: number;
}

export interface PreTradeAuditResult {
  allowed: boolean;
  blockedByRule: TradeReflectionRule | null;
  matchedRewardRule: TradeReflectionRule | null;
  rewardBoostDelta: number;
  blockReason: string | null;
  auditSummary: string;
}

export interface PatternMemorySummary {
  minPromotionSamples: number;
  totalSnapshotsLearned: number;
  completedLiveTradesCount: number;
  paperTradesCount: number;
  rejectedSetupsCount: number;
  promotedWinningCount: number;
  promotedTrapCount: number;
  observingPatternsCount: number;
  lastTrainedAtMs: number | null;
  lastTrainedProvider: string;
  lastTrainingNote: string;
  topWinningPatterns: LearnedPatternRecord[];
  avoidedLosingTraps: LearnedPatternRecord[];
  observingPatterns: LearnedPatternRecord[];
  recentSnapshots: LearningSnapshotRecord[];
  liveSignalMatches: Array<{
    pair: string;
    marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
    marketRegime: MarketRegimeBucket;
    match: LivePatternMatchEvaluation;
  }>;
  activePenaltyRules?: TradeReflectionRule[];
  activeRewardLessons?: TradeReflectionRule[];
  blockedByPenaltyCount?: number;
}

export interface AutoPilotStatusPayload {
  activeBroker: BrokerProvider;
  savedBrokers: SavedBrokerSummary[];
  supportedMarkets: string[];
  executionMode: ExecutionMode;
  extraProfitMode: boolean;
  engineStatus: EngineLifecycleStatus;
  agentPipelineStage: string;
  staleDataPaused: boolean;
  lastMarketDataAt: number | null;
  brokerVerified: boolean;
  envSecretsAvailable: {
    coindcx: boolean;
    delta: boolean;
  };
  maskedApiKey: string;
  brokerAccountId: string;
  accountHolder: string;
  accountEmail: string;
  inrWalletBalance: number;
  inrLockedBalance: number;
  totalPortfolioInr: number;
  lastSyncedAt: number | null;
  holdings: WalletHoldingItem[];
  brokerOpenPositions: BrokerOpenPositionItem[];
  aiRiskProfile: AiDynamicRiskProfile;
  liveQuantSignals: LiveQuantitativeSignal[];
  killSwitchActive: boolean;
  running: boolean;
  sessionId: string | null;
  investmentInr: number;
  profitTargetInr: number;
  confirmedNetPnlInr: number;
  currentRegime: string;
  activeStrategyLabel: string;
  statusLabel: string;
  lastError: string | null;
  activePosition: ActiveAutoPosition | null;
  activePositions: ActiveAutoPosition[];
  livePositionBidInr: number | null;
  livePositionBidsInr: Record<string, number>;
  aiDecisionLog: AiDecisionLogEntry[];
  pendingEvents: PendingLedgerSyncEvent[];
  reconciliationLogs: ReconciliationLogEntry[];
  paperTrading: PaperTradingState;
  patternMemory?: PatternMemorySummary;
  pendingLearningSnapshots?: LearningSnapshotRecord[];
  pendingLearnedPatterns?: LearnedPatternRecord[];
  pendingTradeReflections?: TradeReflectionRule[];
  liveInternetResearch?: LiveInternetResearchBrief | null;
  btcMacroTrend?: BtcMacroTrendState;
  dualAiRouting?: DualAiRoutingSummary;
  armedWatchlist?: ArmedTradePlan[];
  armedTelemetry?: ArmedWatchlistTelemetry;
  strategyPlaybook?: LocalStrategyPlaybook;
}

export interface LocalStrategyPlaybook {
  version: number;
  compiledAtMs: number;
  compiledByProvider: string;
  minEntryConfidence: number;
  minVolumeRatio: number;
  longRsiRange: [number, number];
  shortRsiRange: [number, number];
  optimalStopLossPct: number;
  emaRule: string;
  allowLong: boolean;
  allowShort: boolean;
  preferredCoins: string[];
  preferredStrategies: string[];
  avoidedMistakeCategories: string[];
  winningPatternsCount: number;
  avoidedTrapsCount: number;
  activePenaltiesCount: number;
  activeRewardsCount: number;
  last24hWinCount?: number;
  last24hAvgWinInr?: number;
  last24hWindowHours?: number;
  builtFrom24hWinsOnly?: boolean;
  cacheSource?: 'MEMORY_CACHE' | 'DISK_CACHE' | 'REBUILT_24H';
  summaryNote: string;
}

export interface ArmedTradePlan {
  id: string;
  instrument: string;
  baseAsset: string;
  broker: BrokerProvider;
  marketType: 'SPOT' | 'FUTURES' | 'OPTIONS';
  direction: TradeDirection;
  triggerKind: 'IMMEDIATE' | 'BREAKOUT' | 'PULLBACK' | 'BREAKDOWN';
  triggerPriceInr: number;
  triggerPriceUsd?: number;
  triggerZoneMinInr: number;
  triggerZoneMaxInr: number;
  currentPriceInr: number;
  currentPriceUsd?: number;
  distancePct: number;
  preValidatedQuantity: number;
  preValidatedNotionalInr: number;
  preValidatedLots?: number;
  preValidatedLeverage: number;
  futuresPair?: string;
  futuresMarginCurrency?: 'INR' | 'USDT';
  productId?: number;
  contractValue?: number;
  usdInrRate?: number;
  stopLossInr: number;
  takeProfitInr: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxAllowedSpreadPct: number;
  confidenceScore: number;
  strategyUsed: string;
  aiApproved: boolean;
  aiApprovalId: string;
  aiApprovedAt: number;
  aiResearchUsed: boolean;
  aiProviderLabel: string;
  aiReason: string;
  marketRegime: string;
  armedAt: number;
  validUntil: number;
  status: 'ARMED' | 'FIRING' | 'EXECUTED' | 'EXPIRED';
  patternMatchTag?: string;
  patternConfidenceDelta?: number;
}

export interface ArmedWatchlistTelemetry {
  streamMode: 'WEBSOCKET_LIVE' | 'FAST_POLL_LIVE' | 'STANDBY';
  streamConnected: boolean;
  streamBroker: BrokerProvider;
  lastTickAt: number | null;
  lastPreAnalysisAt: number | null;
  nextPreAnalysisAt: number | null;
  lastTriggerDispatchMs: number | null;
  lastExecutionLatencyMs: number | null;
  lastTriggeredInstrument: string | null;
  armedCount: number;
}
