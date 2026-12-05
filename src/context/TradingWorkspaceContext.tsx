import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { ExecutionMode } from '../engine/riskEngine';
import {
  auth,
  BLUEPRINT_LIMITS,
  browserPopupRedirectResolver,
  db,
  formatFirebaseAuthError,
  googleProvider,
  handleFirestoreError,
  OperationType,
  sanitizePair,
  sanitizeString,
} from '../lib/firebase';
import {
  AppPage,
  AppSection,
  AssistantChatMessage,
  AutoPilotStatusPayload,
  AutoStrategyRanking,
  BrokerProvider,
  BrokerTestResult,
  CapitalLedgerDoc,
  EncryptedBrokerEnvelope,
  FeatureModalId,
  LearnedPatternRecord,
  LearningSnapshotRecord,
  LocalStrategyPlaybook,
  MarketIntelligencePayload,
  MarketTicker,
  OutboundIpMeta,
  PaperTradingState,
  PatternMemorySummary,
  PendingLedgerSyncEvent,
  RealTradeFillItem,
  RiskConfigDoc,
  SavedBrokerSummary,
  ScheduledInvestmentDoc,
  SpotPositionDoc,
  SystemHealthPayload,
  TradeReflectionRule,
  TradingSessionDoc,
} from '../types/trading';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function getBrokerDisplayName(broker: BrokerProvider): string {
  if (broker === 'delta_india') return 'Delta Exchange India';
  return 'CoinDCX';
}

interface BrokerConnectApiResponse {
  connected: boolean;
  savedOnly?: boolean;
  savedBroker?: BrokerProvider;
  activeBroker?: BrokerProvider;
  encryptedEnvelope?: EncryptedBrokerEnvelope;
  savedBrokers?: SavedBrokerSummary[];
  envSecretsAvailable?: {
    coindcx: boolean;
    delta: boolean;
  };
  maskedApiKey?: string;
  brokerAccountId?: string;
  accountHolder?: string;
  accountEmail?: string;
  inrAvailable?: number;
  inrLocked?: number;
  totalPortfolioInr?: number;
  lastSyncedAt?: number | null;
  tradeHistory?: RealTradeFillItem[];
  message?: string | null;
  error?: string;
}

interface StoredBrokerVaultDoc extends EncryptedBrokerEnvelope {
  id: string;
  isActive: boolean;
}

interface TradingWorkspaceContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;

  activePage: AppPage;
  setActivePage: (page: AppPage) => void;
  activeSection: AppSection;
  setActiveSection: (section: AppSection) => void;
  openModal: FeatureModalId | null;
  setOpenModal: (modal: FeatureModalId | null) => void;

  selectedBroker: BrokerProvider;
  setSelectedBroker: (broker: BrokerProvider) => void;
  savedBrokers: SavedBrokerSummary[];
  executionMode: ExecutionMode;
  setExecutionMode: (mode: ExecutionMode) => void;
  extraProfitMode: boolean;
  toggleExtraProfitMode: (enabled: boolean) => Promise<void>;

  outboundIp: string | null;
  outboundIpMeta: OutboundIpMeta;
  brokerConnected: boolean;
  envSecretsAvailable: { coindcx: boolean; delta: boolean };
  inrWalletBalance: number;
  brokerMessage: string | null;
  connectingBroker: boolean;
  testingBroker: BrokerProvider | null;
  brokerTestResults: Partial<Record<BrokerProvider, BrokerTestResult>>;
  connectBroker: (
    broker: BrokerProvider,
    apiKey?: string,
    apiSecret?: string,
    autoCheckOnly?: boolean,
    saveOnly?: boolean,
    passphrase?: string
  ) => Promise<boolean>;
  activateSavedBroker: (broker: BrokerProvider) => Promise<boolean>;
  deactivateBroker: (broker?: BrokerProvider) => Promise<boolean>;
  testBrokerConnection: (broker: BrokerProvider) => Promise<BrokerTestResult>;
  refreshBrokerData: () => Promise<void>;
  disconnectBroker: (broker?: BrokerProvider, permanentDelete?: boolean) => Promise<void>;

  tickers: MarketTicker[];
  loadingTickers: boolean;
  realTradeHistory: RealTradeFillItem[];
  strategyRankings: AutoStrategyRanking[];
  loadingStrategies: boolean;
  refreshStrategies: () => Promise<void>;

  riskConfig: RiskConfigDoc | null;
  updatingKillSwitch: boolean;
  toggleKillSwitch: (active: boolean) => Promise<void>;

  sessions: TradingSessionDoc[];
  activeSession: TradingSessionDoc | null;
  positions: SpotPositionDoc[];
  recentPositions: SpotPositionDoc[];
  capitalEntries: CapitalLedgerDoc[];
  scheduledInvestments: ScheduledInvestmentDoc[];
  autoPilot: AutoPilotStatusPayload | null;

  totalLifetimeNetProfitInr: number;
  todayNetProfitInr: number;
  totalClosedTradesCount: number;
  overallWinRatePct: number;

  startingOrStopping: boolean;
  actionError: string | null;
  clearActionError: () => void;
  startAutonomousTrading: (
    investmentInr: number,
    profitTargetInr: number,
    mode?: ExecutionMode
  ) => Promise<void>;
  stopAutonomousTrading: (sellOpenPosition?: boolean) => Promise<void>;
  closeAllPositions: () => Promise<void>;
  emergencyStopTrading: () => Promise<void>;
  startFreshTargetCycle: (
    investmentInr: number,
    profitTargetInr: number,
    mode?: ExecutionMode
  ) => Promise<void>;

  schedulingInvestment: boolean;
  scheduleFutureInvestment: (params: {
    extraAmountInr: number;
    profitTargetInr?: number;
    broker?: BrokerProvider;
    scheduledForMs: number;
    scheduledDateLabel: string;
    executionMode: ExecutionMode;
    note?: string;
  }) => Promise<void>;
  editScheduledInvestment: (
    scheduleId: string,
    params: {
      extraAmountInr: number;
      profitTargetInr?: number;
      broker?: BrokerProvider;
      scheduledForMs: number;
      scheduledDateLabel: string;
      executionMode: ExecutionMode;
      note?: string;
    }
  ) => Promise<void>;
  cancelScheduledInvestment: (scheduleId: string) => Promise<void>;

  // Isolated Paper Trading
  paperTrading: PaperTradingState | null;
  updatingPaper: boolean;
  togglePaperTrading: (enabled: boolean, virtualCapitalInr?: number) => Promise<void>;
  resetPaperTrading: (virtualCapitalInr?: number) => Promise<void>;

  // Research & Market Intelligence
  marketIntelligence: MarketIntelligencePayload | null;
  loadingIntelligence: boolean;
  refreshMarketIntelligence: (force?: boolean) => Promise<void>;

  // System Health & Reconciliation
  systemHealth: SystemHealthPayload | null;
  loadingHealth: boolean;
  reconciling: boolean;
  refreshSystemHealth: (forceProbe?: boolean) => Promise<void>;
  runReconciliation: () => Promise<void>;

  // AI Chat Assistant
  chatMessages: AssistantChatMessage[];
  sendingChat: boolean;
  sendChatMessage: (text: string) => Promise<void>;
  clearChatHistory: () => void;

  // Adaptive Self-Learning Pattern Memory & Reward/Penalty Reflection Rules
  patternMemory: PatternMemorySummary | null;
  learningSnapshots: LearningSnapshotRecord[];
  learnedPatterns: LearnedPatternRecord[];
  tradeReflections: TradeReflectionRule[];
  trainingPatterns: boolean;
  runPatternTrainingNow: () => Promise<void>;
  refreshingPlaybook: boolean;
  playbookRefreshMessage: string | null;
  refreshStrategyPlaybook: () => Promise<void>;
}

const TradingWorkspaceContext = createContext<TradingWorkspaceContextValue | null>(null);

export function TradingWorkspaceProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activePage, setActivePage] = useState<AppPage>('home');
  const [activeSection, setActiveSection] = useState<AppSection>('home');
  const [openModal, setOpenModal] = useState<FeatureModalId | null>(null);
  const [selectedBroker, setSelectedBroker] = useState<BrokerProvider>('coindcx');
  const [savedBrokers, setSavedBrokers] = useState<SavedBrokerSummary[]>([]);
  const [storedVaultDocs, setStoredVaultDocs] = useState<StoredBrokerVaultDoc[]>([]);
  const [deletedBrokers, setDeletedBrokers] = useState<BrokerProvider[]>([]);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('AI_AUTO');
  const [extraProfitMode, setExtraProfitMode] = useState(false);

  const [outboundIp, setOutboundIp] = useState<string | null>(null);
  const [outboundIpMeta, setOutboundIpMeta] = useState<OutboundIpMeta>({
    ip: null,
    isStaticConfigured: false,
    egressMode: 'Detecting outbound IPv4...',
  });
  const [brokerConnected, setBrokerConnected] = useState(false);
  const [envSecretsAvailable, setEnvSecretsAvailable] = useState<{
    coindcx: boolean;
    delta: boolean;
  }>({ coindcx: false, delta: false });
  const [inrWalletBalance, setInrWalletBalance] = useState(0);
  const [brokerMessage, setBrokerMessage] = useState<string | null>(null);
  const [connectingBroker, setConnectingBroker] = useState(false);
  const [testingBroker, setTestingBroker] = useState<BrokerProvider | null>(null);
  const [brokerTestResults, setBrokerTestResults] = useState<
    Partial<Record<BrokerProvider, BrokerTestResult>>
  >({});

  const [tickers, setTickers] = useState<MarketTicker[]>([]);
  const [loadingTickers, setLoadingTickers] = useState(true);
  const [realTradeHistory, setRealTradeHistory] = useState<RealTradeFillItem[]>([]);
  const [strategyRankings, setStrategyRankings] = useState<AutoStrategyRanking[]>([]);
  const [loadingStrategies, setLoadingStrategies] = useState(false);

  const [riskConfig, setRiskConfig] = useState<RiskConfigDoc | null>(null);
  const [updatingKillSwitch, setUpdatingKillSwitch] = useState(false);

  const [sessions, setSessions] = useState<TradingSessionDoc[]>([]);
  const [positions, setPositions] = useState<SpotPositionDoc[]>([]);
  const [capitalEntries, setCapitalEntries] = useState<CapitalLedgerDoc[]>([]);
  const [scheduledInvestments, setScheduledInvestments] = useState<ScheduledInvestmentDoc[]>([]);
  const [autoPilot, setAutoPilot] = useState<AutoPilotStatusPayload | null>(null);

  const [startingOrStopping, setStartingOrStopping] = useState(false);
  const [schedulingInvestment, setSchedulingInvestment] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [updatingPaper, setUpdatingPaper] = useState(false);
  const [marketIntelligence, setMarketIntelligence] = useState<MarketIntelligencePayload | null>(null);
  const [loadingIntelligence, setLoadingIntelligence] = useState(false);
  const [systemHealth, setSystemHealth] = useState<SystemHealthPayload | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  const [chatMessages, setChatMessages] = useState<AssistantChatMessage[]>([
    {
      id: 'welcome_msg',
      role: 'assistant',
      content:
        'Namaste! Main LaxmiAI Assistant hoon. Aap Hindi, Hinglish ya English mein kuch bhi pooch sakte hain — jaise "Aaj kitna profit hua?", "Abhi kaunsi position open hai?", ya "BTC trade kyun liya / reject kiya?". Main sirf aapke live broker aur session data se jawab dunga.',
      timestamp: Date.now(),
    },
  ]);
  const [sendingChat, setSendingChat] = useState(false);
  const [learningSnapshots, setLearningSnapshots] = useState<LearningSnapshotRecord[]>([]);
  const [learnedPatterns, setLearnedPatterns] = useState<LearnedPatternRecord[]>([]);
  const [tradeReflections, setTradeReflections] = useState<TradeReflectionRule[]>([]);
  const [trainingPatterns, setTrainingPatterns] = useState(false);
  const [refreshingPlaybook, setRefreshingPlaybook] = useState(false);
  const [playbookRefreshMessage, setPlaybookRefreshMessage] = useState<string | null>(null);

  const signingInRef = useRef(false);
  const syncingEventsRef = useRef(false);
  const syncingLearningRef = useRef(false);
  const processedEventIdsRef = useRef<Set<string>>(new Set());
  const applyingScheduleRef = useRef<Set<string>>(new Set());
  const hydratedVaultSigRef = useRef<string>('');
  const hydratedLearningSigRef = useRef<string>('');
  const sessionsRef = useRef<TradingSessionDoc[]>([]);
  const positionsRef = useRef<SpotPositionDoc[]>([]);
  const storedVaultDocsRef = useRef<StoredBrokerVaultDoc[]>([]);
  const learningSnapshotsRef = useRef<LearningSnapshotRecord[]>([]);
  const learnedPatternsRef = useRef<LearnedPatternRecord[]>([]);
  const tradeReflectionsRef = useRef<TradeReflectionRule[]>([]);
  const sessionsLoadedRef = useRef(false);
  const positionsLoadedRef = useRef(false);
  const learningLoadedRef = useRef(false);

  const clearActionError = useCallback(() => setActionError(null), []);

  const authFetch = useCallback(async (url: string, init: RequestInit = {}): Promise<Response> => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Authentication session not active. Please sign in with Google.');
    }
    const token = await currentUser.getIdToken();
    const baseHeaders = new Headers(init.headers || {});
    baseHeaders.set('Authorization', `Bearer ${token}`);
    const firstResp = await fetch(url, { ...init, headers: baseHeaders });
    if (firstResp.status === 401 && auth.currentUser) {
      const refreshedToken = await auth.currentUser.getIdToken(true);
      const retryHeaders = new Headers(init.headers || {});
      retryHeaders.set('Authorization', `Bearer ${refreshedToken}`);
      return fetch(url, { ...init, headers: retryHeaders });
    }
    return firstResp;
  }, []);

  // 1. Auth listener + UserProfile & RiskConfig bootstrap
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (!firebaseUser) {
        setSessions([]);
        setPositions([]);
        setCapitalEntries([]);
        setScheduledInvestments([]);
        setRiskConfig(null);
        setAutoPilot(null);
        setBrokerConnected(false);
        setRealTradeHistory([]);
        setSavedBrokers([]);
        setStoredVaultDocs([]);
        setDeletedBrokers([]);
        setBrokerTestResults({});
        setLearningSnapshots([]);
        setLearnedPatterns([]);
        setTradeReflections([]);
        hydratedVaultSigRef.current = '';
        hydratedLearningSigRef.current = '';
        sessionsRef.current = [];
        positionsRef.current = [];
        storedVaultDocsRef.current = [];
        learningSnapshotsRef.current = [];
        learnedPatternsRef.current = [];
        tradeReflectionsRef.current = [];
        sessionsLoadedRef.current = false;
        positionsLoadedRef.current = false;
        learningLoadedRef.current = false;
        return;
      }

      // Restore user's explicitly deleted broker keys so server env defaults never override deletions
      try {
        const rawDeleted = window.localStorage.getItem(`laxmiai_deleted_brokers_${firebaseUser.uid}`);
        if (rawDeleted) {
          const parsed = JSON.parse(rawDeleted) as unknown[];
          const valid = parsed.filter(
            (b): b is BrokerProvider => b === 'coindcx' || b === 'delta_india'
          );
          setDeletedBrokers(valid);
        } else {
          setDeletedBrokers([]);
        }
      } catch {
        setDeletedBrokers([]);
      }

      try {
        const userRef = doc(db, 'users', firebaseUser.uid);
        const userSnap = await getDoc(userRef);
        if (!userSnap.exists()) {
          await setDoc(userRef, {
            uid: firebaseUser.uid,
            displayName: sanitizeString(
              firebaseUser.displayName || 'Trader',
              BLUEPRINT_LIMITS.MAX_NAME_LEN,
              'Trader'
            ),
            baseCurrency: 'INR',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${firebaseUser.uid}`);
      }

      try {
        const riskRef = doc(db, 'riskConfigs', firebaseUser.uid);
        const riskSnap = await getDoc(riskRef);
        if (!riskSnap.exists()) {
          await setDoc(riskRef, {
            userId: firebaseUser.uid,
            killSwitchActive: false,
            maxDailyDrawdownPct: 3.0,
            maxPositionSizePct: 95,
            maxOpenPositions: 20,
            feePct: 0.2,
            slippagePct: 0.1,
            tdsPct: 1.0,
            gstPct: 18.0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `riskConfigs/${firebaseUser.uid}`);
      }
    });

    return () => unsub();
  }, []);

  // 2. Real-time Firestore listeners
  useEffect(() => {
    if (!authReady || !user) return;
    const uid = user.uid;

    const unsubRisk = onSnapshot(
      doc(db, 'riskConfigs', uid),
      (docSnap) => {
        if (!docSnap.exists()) return;
        const d = docSnap.data();
        setRiskConfig({
          userId: String(d.userId),
          killSwitchActive: Boolean(d.killSwitchActive),
          maxDailyDrawdownPct: Number(d.maxDailyDrawdownPct),
          maxPositionSizePct: Number(d.maxPositionSizePct),
          maxOpenPositions: Number(d.maxOpenPositions),
          feePct: Number(d.feePct),
          slippagePct: Number(d.slippagePct),
          tdsPct: Number(d.tdsPct),
          gstPct: Number(d.gstPct),
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
        });
      },
      (err) => handleFirestoreError(err, OperationType.GET, `riskConfigs/${uid}`)
    );

    const unsubSessions = onSnapshot(
      query(collection(db, 'sessions'), where('userId', '==', uid)),
      (snap) => {
        const list: TradingSessionDoc[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              userId: String(d.userId),
              name: String(d.name),
              allocatedCapitalInr: Number(d.allocatedCapitalInr),
              availableCashInr: Number(d.availableCashInr),
              netProfitTargetInr: Number(d.netProfitTargetInr),
              confirmedNetPnlInr: Number(d.confirmedNetPnlInr),
              totalFeesGstInr: Number(d.totalFeesGstInr),
              totalTdsInr: Number(d.totalTdsInr),
              tradesCount: Number(d.tradesCount),
              winsCount: Number(d.winsCount),
              mode: d.mode === 'LIVE_SPOT' ? ('LIVE_SPOT' as const) : ('PAPER' as const),
              status: d.status as TradingSessionDoc['status'],
              createdAt: d.createdAt,
              updatedAt: d.updatedAt,
            };
          })
          .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        sessionsRef.current = list;
        sessionsLoadedRef.current = true;
        setSessions(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'sessions')
    );

    const unsubPositions = onSnapshot(
      query(collection(db, 'positions'), where('userId', '==', uid)),
      (snap) => {
        const list: SpotPositionDoc[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            const stratStr = String(d.strategyTag || '');
            const dir: 'LONG' | 'SHORT' =
              d.direction === 'SHORT' || stratStr.includes('[SHORT]') ? 'SHORT' : 'LONG';
            return {
              id: docSnap.id,
              userId: String(d.userId),
              sessionId: String(d.sessionId),
              pair: String(d.pair),
              direction: dir,
              quantity: Number(d.quantity),
              entryPriceInr: Number(d.entryPriceInr),
              grossBuyInr: Number(d.grossBuyInr),
              buyFeeGstInr: Number(d.buyFeeGstInr),
              stopLossInr: Number(d.stopLossInr),
              targetPriceInr: Number(d.targetPriceInr),
              exitPriceInr: Number(d.exitPriceInr),
              sellFeeGstInr: Number(d.sellFeeGstInr),
              sellTdsInr: Number(d.sellTdsInr),
              netRealizedPnlInr: Number(d.netRealizedPnlInr),
              status: d.status === 'CLOSED' ? ('CLOSED' as const) : ('OPEN' as const),
              strategyTag: stratStr,
              createdAt: d.createdAt,
              updatedAt: d.updatedAt,
            };
          })
          .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        positionsRef.current = list;
        positionsLoadedRef.current = true;
        setPositions(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'positions')
    );

    const unsubLedger = onSnapshot(
      query(collection(db, 'capitalEntries'), where('userId', '==', uid)),
      (snap) => {
        const list: CapitalLedgerDoc[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              userId: String(d.userId),
              sessionId: String(d.sessionId),
              entryType: d.entryType as CapitalLedgerDoc['entryType'],
              pair: String(d.pair),
              grossAmountInr: Number(d.grossAmountInr),
              feeGstInr: Number(d.feeGstInr),
              tdsInr: Number(d.tdsInr),
              netAmountInr: Number(d.netAmountInr),
              note: String(d.note),
              createdAt: d.createdAt,
            };
          })
          .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
        setCapitalEntries(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'capitalEntries')
    );

    const unsubSchedules = onSnapshot(
      query(collection(db, 'scheduledInvestments'), where('userId', '==', uid)),
      (snap) => {
        const list: ScheduledInvestmentDoc[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              userId: String(d.userId),
              extraAmountInr: Number(d.extraAmountInr),
              profitTargetInr: typeof d.profitTargetInr === 'number' ? Number(d.profitTargetInr) : undefined,
              broker:
                d.broker === 'coindcx' || d.broker === 'delta_india'
                  ? (d.broker as BrokerProvider)
                  : undefined,
              scheduledForMs: Number(d.scheduledForMs),
              scheduledDateLabel: String(d.scheduledDateLabel),
              executionMode: d.executionMode as ExecutionMode,
              status: d.status as ScheduledInvestmentDoc['status'],
              note: String(d.note),
              createdAt: d.createdAt,
              updatedAt: d.updatedAt,
            };
          })
          .sort((a, b) => a.scheduledForMs - b.scheduledForMs);
        setScheduledInvestments(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'scheduledInvestments')
    );

    const unsubVault = onSnapshot(
      query(collection(db, 'brokerVault'), where('userId', '==', uid)),
      (snap) => {
        const list: StoredBrokerVaultDoc[] = snap.docs
          .filter((docSnap) => {
            const b = docSnap.data().broker;
            return b === 'coindcx' || b === 'delta_india';
          })
          .map((docSnap) => {
            const d = docSnap.data();
            const broker: BrokerProvider =
              d.broker === 'delta_india' ? 'delta_india' : 'coindcx';
            return {
              id: docSnap.id,
              broker,
              ivHex: String(d.ivHex || ''),
              authTagHex: String(d.authTagHex || ''),
              cipherHex: String(d.cipherHex || ''),
              maskedKey: String(d.maskedKey || ''),
              isActive: Boolean(d.isActive),
            };
          })
          .filter((item) => item.ivHex && item.authTagHex && item.cipherHex);
        storedVaultDocsRef.current = list;
        setStoredVaultDocs(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'brokerVault')
    );

    const unsubLearningSnapshots = onSnapshot(
      query(collection(db, 'learningSnapshots'), where('userId', '==', uid)),
      (snap) => {
        const list: LearningSnapshotRecord[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              pair: String(d.pair),
              broker: d.broker === 'delta_india' ? ('delta_india' as const) : ('coindcx' as const),
              marketType:
                d.marketType === 'FUTURES' || d.marketType === 'OPTIONS'
                  ? (d.marketType as 'FUTURES' | 'OPTIONS')
                  : ('SPOT' as const),
              outcomeKind:
                d.outcomeKind === 'PAPER_TRADE' || d.outcomeKind === 'REJECTED_SETUP'
                  ? (d.outcomeKind as 'PAPER_TRADE' | 'REJECTED_SETUP')
                  : ('COMPLETED_TRADE' as const),
              marketRegime: d.marketRegime as LearningSnapshotRecord['marketRegime'],
              strategyUsed: String(d.strategyUsed || 'LaxmiAI Quant'),
              rsi14: Number(d.rsi14) || 50,
              macdHist: Number(d.macdHist) || 0,
              emaAlignment: d.emaAlignment as LearningSnapshotRecord['emaAlignment'],
              volumeRatio: Number(d.volumeRatio) || 1,
              spreadPct: Number(d.spreadPct) || 0,
              atrPct: Number(d.atrPct) || 0,
              confluenceScore: Number(d.confluenceScore) || 0,
              hourIst: Number(d.hourIst) || 0,
              timeBucketIst: String(d.timeBucketIst || 'IST Morning'),
              entryQuality: String(d.entryQuality || 'Constructive'),
              holdDurationSec: Number(d.holdDurationSec) || 0,
              feesInr: Number(d.feesInr) || 0,
              netPnlInr: Number(d.netPnlInr) || 0,
              maxDrawdownPct: Number(d.maxDrawdownPct) || 0,
              exitReason: String(d.exitReason || ''),
              recordedAtMs: Number(d.recordedAtMs) || Date.now(),
            };
          })
          .sort((a, b) => b.recordedAtMs - a.recordedAtMs);
        learningSnapshotsRef.current = list;
        learningLoadedRef.current = true;
        setLearningSnapshots(list);
      },
      (err) => console.warn('Learning snapshots listener warning:', err)
    );

    const unsubLearnedPatterns = onSnapshot(
      query(collection(db, 'learnedPatterns'), where('userId', '==', uid)),
      (snap) => {
        const list: LearnedPatternRecord[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              signatureKey: String(d.signatureKey),
              category: d.category === 'LOSING_TRAP' ? ('LOSING_TRAP' as const) : ('WINNING' as const),
              status: d.status === 'LIVE_PROMOTED' ? ('LIVE_PROMOTED' as const) : ('OBSERVING' as const),
              promotedToLive: Boolean(d.promotedToLive),
              backtestVerified: Boolean(d.backtestVerified),
              title: String(d.title || 'Pattern'),
              summary: String(d.summary || ''),
              marketType: d.marketType as LearnedPatternRecord['marketType'],
              marketRegime: d.marketRegime as LearnedPatternRecord['marketRegime'],
              pairFilter: String(d.pairFilter || 'ALL'),
              timeBucketIst: String(d.timeBucketIst || 'ALL'),
              sampleCount: Number(d.sampleCount) || 1,
              liveTradesCount: Number(d.liveTradesCount) || 0,
              paperTradesCount: Number(d.paperTradesCount) || 0,
              winRatePct: Number(d.winRatePct) || 0,
              avgNetPnlInr: Number(d.avgNetPnlInr) || 0,
              totalNetPnlInr: Number(d.totalNetPnlInr) || 0,
              avgMaxDrawdownPct: Number(d.avgMaxDrawdownPct) || 0,
              confidenceDelta: Number(d.confidenceDelta) || 0,
              sizeMultiplier: Number(d.sizeMultiplier) || 1,
              aiProviderLabel: String(d.aiProviderLabel || 'LaxmiAI Pattern Engine'),
              lastTrainedAtMs: Number(d.lastTrainedAtMs) || Date.now(),
            };
          })
          .sort((a, b) => Number(b.promotedToLive) - Number(a.promotedToLive) || b.sampleCount - a.sampleCount);
        learnedPatternsRef.current = list;
        setLearnedPatterns(list);
      },
      (err) => console.warn('Learned patterns listener warning:', err)
    );

    const unsubTradeReflections = onSnapshot(
      query(collection(db, 'tradeReflections'), where('userId', '==', uid)),
      (snap) => {
        const list: TradeReflectionRule[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              signatureKey: String(d.signatureKey || docSnap.id),
              ruleType: d.ruleType === 'REWARD' ? ('REWARD' as const) : ('PENALTY' as const),
              mistakeCategory: String(
                d.mistakeCategory || 'GENERAL_STOP_OUT'
              ) as TradeReflectionRule['mistakeCategory'],
              direction: d.direction === 'SHORT' ? ('SHORT' as const) : ('LONG' as const),
              pair: String(d.pair || 'BTCINR'),
              baseAsset: String(d.baseAsset || 'BTC'),
              marketType: (d.marketType === 'FUTURES' || d.marketType === 'OPTIONS'
                ? d.marketType
                : 'SPOT') as TradeReflectionRule['marketType'],
              marketRegime: (d.marketRegime === 'Sideways' ||
              d.marketRegime === 'High Volatility' ||
              d.marketRegime === 'Breakout'
                ? d.marketRegime
                : 'Trending') as TradeReflectionRule['marketRegime'],
              strategyUsed: String(d.strategyUsed || 'LaxmiAI Quant'),
              btcTrendAtEntry: (d.btcTrendAtEntry === 'BULLISH' || d.btcTrendAtEntry === 'BEARISH'
                ? d.btcTrendAtEntry
                : 'NEUTRAL') as TradeReflectionRule['btcTrendAtEntry'],
              rsiAtEntry: Number(d.rsiAtEntry) || 50,
              volumeRatioAtEntry: Number(d.volumeRatioAtEntry) || 1,
              trustWeightDelta: Number(d.trustWeightDelta) || 0,
              occurrences: Number(d.occurrences) || 1,
              avgNetPnlInr: Number(d.avgNetPnlInr) || 0,
              lastNetPnlInr: Number(d.lastNetPnlInr) || 0,
              diagnosis: String(d.diagnosis || ''),
              exitReason: String(d.exitReason || ''),
              activeBlockUntilMs: Number(d.activeBlockUntilMs) || 0,
              recordedAtMs: Number(d.recordedAtMs) || Date.now(),
            };
          })
          .sort((a, b) => b.recordedAtMs - a.recordedAtMs);
        tradeReflectionsRef.current = list;
        setTradeReflections(list);
      },
      (err) => console.warn('Trade reflections listener warning:', err)
    );

    return () => {
      unsubRisk();
      unsubSessions();
      unsubPositions();
      unsubLedger();
      unsubSchedules();
      unsubVault();
      unsubLearningSnapshots();
      unsubLearnedPatterns();
      unsubTradeReflections();
    };
  }, [authReady, user]);

  const activeSession = useMemo(() => {
    return (
      sessions.find((s) => s.status === 'ACTIVE') ??
      sessions.find((s) => s.status === 'PAUSED') ??
      sessions[0] ??
      null
    );
  }, [sessions]);

  const recentPositions = useMemo(() => {
    if (!activeSession) return positions.slice(0, 12);
    return positions.filter((p) => p.sessionId === activeSession.id).slice(0, 12);
  }, [positions, activeSession]);

  const {
    totalLifetimeNetProfitInr,
    todayNetProfitInr,
    totalClosedTradesCount,
    overallWinRatePct,
  } = useMemo(() => {
    const closed = positions.filter((p) => p.status === 'CLOSED');
    const nowDate = new Date();
    const todayKey = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(
      nowDate.getDate()
    ).padStart(2, '0')}`;

    let lifetime = 0;
    let today = 0;
    let wins = 0;

    for (const p of closed) {
      lifetime += p.netRealizedPnlInr;
      if (p.netRealizedPnlInr > 0) wins += 1;
      const tsDate = p.updatedAt?.toDate?.() ?? p.createdAt?.toDate?.();
      if (tsDate) {
        const k = `${tsDate.getFullYear()}-${String(tsDate.getMonth() + 1).padStart(2, '0')}-${String(
          tsDate.getDate()
        ).padStart(2, '0')}`;
        if (k === todayKey) {
          today += p.netRealizedPnlInr;
        }
      }
    }

    if (closed.length === 0 && sessions.length > 0) {
      lifetime = sessions.reduce((acc, s) => acc + s.confirmedNetPnlInr, 0);
    }

    const winRate = closed.length > 0 ? round2((wins / closed.length) * 100) : 0;
    return {
      totalLifetimeNetProfitInr: round2(lifetime),
      todayNetProfitInr: round2(today),
      totalClosedTradesCount: closed.length,
      overallWinRatePct: winRate,
    };
  }, [positions, sessions]);

  // 3. Server Static Outbound IP Metadata
  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;
    (async () => {
      try {
        const resp = await authFetch('/api/broker/outbound-ip');
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as {
          ip?: string;
          isStaticConfigured?: boolean;
          egressMode?: string;
        };
        if (data.ip) {
          setOutboundIp(data.ip);
          setOutboundIpMeta({
            ip: data.ip,
            isStaticConfigured: Boolean(data.isStaticConfigured),
            egressMode: data.egressMode || 'Dedicated IPv4 Server Egress',
          });
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user, authFetch]);

  // 3b. Hydrate Persistent Server-Encrypted Broker Vault Entries from Firestore Automatically
  useEffect(() => {
    if (!authReady || !user || storedVaultDocs.length === 0) return;
    const sig = storedVaultDocs
      .map((d) => `${d.broker}:${d.maskedKey}:${d.isActive ? 1 : 0}`)
      .sort()
      .join('|');
    if (hydratedVaultSigRef.current === sig) return;
    hydratedVaultSigRef.current = sig;

    let cancelled = false;
    (async () => {
      try {
        const resp = await authFetch('/api/broker/hydrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entries: storedVaultDocs.map((d) => ({
              broker: d.broker,
              ivHex: d.ivHex,
              authTagHex: d.authTagHex,
              cipherHex: d.cipherHex,
              maskedKey: d.maskedKey,
              isActive: d.isActive,
            })),
          }),
        });
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as BrokerConnectApiResponse;
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        if (data.connected && data.activeBroker) {
          setSelectedBroker(data.activeBroker);
          setBrokerConnected(true);
          if (typeof data.inrAvailable === 'number') {
            setInrWalletBalance(Number(data.inrAvailable) || 0);
          }
          if (Array.isArray(data.tradeHistory)) {
            setRealTradeHistory(data.tradeHistory);
          }
        }
      } catch {
        // ignore transient hydration failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user, storedVaultDocs, authFetch]);

  // 3c. Hydrate Persisted Firestore Learning Snapshots, Learned Patterns & Reflection Rules into Server Memory
  useEffect(() => {
    if (
      !authReady ||
      !user ||
      (learningSnapshots.length === 0 && learnedPatterns.length === 0 && tradeReflections.length === 0)
    ) {
      return;
    }
    const sig = `${learningSnapshots.length}:${learningSnapshots[0]?.id ?? ''}:${learnedPatterns.length}:${learnedPatterns[0]?.lastTrainedAtMs ?? 0}:${tradeReflections.length}:${tradeReflections[0]?.recordedAtMs ?? 0}`;
    if (hydratedLearningSigRef.current === sig) return;
    hydratedLearningSigRef.current = sig;

    void authFetch('/api/learning/hydrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snapshots: learningSnapshots.slice(0, 300),
        patterns: learnedPatterns.slice(0, 32),
        reflections: tradeReflections.slice(0, 80),
      }),
    }).catch(() => null);
  }, [authReady, user, learningSnapshots, learnedPatterns, tradeReflections, authFetch]);

  // 4. Live Public Market Tickers
  const effectiveBroker: BrokerProvider = autoPilot?.brokerVerified
    ? autoPilot.activeBroker
    : selectedBroker;

  useEffect(() => {
    let cancelled = false;
    const loadTickers = async () => {
      try {
        const resp = await fetch(`/api/market/tickers?broker=${effectiveBroker}`);
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as { tickers?: MarketTicker[] };
        if (Array.isArray(data.tickers)) {
          setTickers(data.tickers);
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoadingTickers(false);
      }
    };

    setLoadingTickers(true);
    void loadTickers();
    const timer = window.setInterval(() => void loadTickers(), 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [effectiveBroker]);

  // 5. Live Quantitative Strategy Rankings
  const refreshStrategies = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingStrategies(true);
    try {
      const resp = await authFetch(
        `/api/strategies/autonomous?broker=${effectiveBroker}&mode=${executionMode}`
      );
      if (!resp.ok) return;
      const data = (await resp.json()) as { rankings?: AutoStrategyRanking[] };
      if (Array.isArray(data.rankings)) {
        setStrategyRankings(data.rankings);
      }
    } catch {
      // ignore
    } finally {
      setLoadingStrategies(false);
    }
  }, [authFetch, effectiveBroker, executionMode]);

  useEffect(() => {
    if (authReady && user) {
      void refreshStrategies();
    }
  }, [authReady, user, refreshStrategies]);

  // Helper: Persist Server-Encrypted Broker Envelope into Owner-Only Firestore /brokerVault
  // Uses live onSnapshot vault state instead of getDoc() so non-existent docs never trigger
  // resource-null security-rule denials on first-time credential creation.
  const persistBrokerEnvelopeToVault = useCallback(
    async (envelope: EncryptedBrokerEnvelope, markActive: boolean) => {
      if (!auth.currentUser) return;
      const uid = auth.currentUser.uid;
      const vaultDocId = `${uid}_${envelope.broker}`;
      const vaultRef = doc(db, 'brokerVault', vaultDocId);
      const updatePayload = {
        ivHex: envelope.ivHex,
        authTagHex: envelope.authTagHex,
        cipherHex: envelope.cipherHex,
        maskedKey: envelope.maskedKey,
        isActive: markActive,
        updatedAt: serverTimestamp(),
      };
      const createPayload = {
        userId: uid,
        broker: envelope.broker,
        ...updatePayload,
        createdAt: serverTimestamp(),
      };

      try {
        const existsInVault = storedVaultDocsRef.current.some((d) => d.id === vaultDocId);
        if (existsInVault) {
          try {
            await updateDoc(vaultRef, updatePayload);
          } catch {
            await setDoc(vaultRef, createPayload);
          }
        } else {
          try {
            await setDoc(vaultRef, createPayload);
          } catch {
            await updateDoc(vaultRef, updatePayload);
          }
        }
        if (markActive) {
          for (const other of storedVaultDocsRef.current) {
            if (other.broker !== envelope.broker && other.isActive) {
              await updateDoc(doc(db, 'brokerVault', other.id), {
                isActive: false,
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
          }
        }
      } catch (err) {
        console.warn('Persistent broker vault sync skipped:', err);
      }
    },
    []
  );

  // Helper: Sync single-active-broker flag across Firestore /brokerVault docs
  const syncActiveFlagInVault = useCallback(
    async (activeBroker: BrokerProvider | null) => {
      if (!auth.currentUser) return;
      for (const item of storedVaultDocs) {
        const shouldBeActive = activeBroker !== null && item.broker === activeBroker;
        if (item.isActive !== shouldBeActive) {
          await updateDoc(doc(db, 'brokerVault', item.id), {
            isActive: shouldBeActive,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }
    },
    [storedVaultDocs]
  );

  // 6. Connect / Activate / Deactivate / Test / Refresh / Delete Real Broker Account
  const connectBroker = useCallback(
    async (
      broker: BrokerProvider,
      apiKey?: string,
      apiSecret?: string,
      autoCheckOnly = false,
      saveOnly = false,
      passphrase?: string
    ): Promise<boolean> => {
      if (!auth.currentUser) return false;
      setConnectingBroker(true);
      if (!autoCheckOnly) {
        setBrokerMessage(null);
        setActionError(null);
      }
      try {
        const currentDeleted = (() => {
          if (!auth.currentUser) return deletedBrokers;
          try {
            const raw = window.localStorage.getItem(`laxmiai_deleted_brokers_${auth.currentUser.uid}`);
            if (raw) {
              const arr = JSON.parse(raw) as unknown[];
              return arr.filter(
                (b): b is BrokerProvider => b === 'coindcx' || b === 'delta_india'
              );
            }
          } catch {
            // ignore
          }
          return deletedBrokers;
        })();

        const resp = await authFetch('/api/broker/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            broker,
            apiKey: apiKey?.trim() || undefined,
            apiSecret: apiSecret?.trim() || undefined,
            passphrase: passphrase?.trim() || undefined,
            autoCheckOnly,
            saveOnly,
            deletedBrokers: autoCheckOnly ? currentDeleted : undefined,
          }),
        });
        const data = (await resp.json()) as BrokerConnectApiResponse;
        if (data.envSecretsAvailable) {
          setEnvSecretsAvailable(data.envSecretsAvailable);
        }
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        if (data.activeBroker && !data.savedOnly) {
          setSelectedBroker(data.activeBroker);
        }
        const isOk = Boolean(resp.ok && data.connected);
        if (!data.savedOnly) {
          setBrokerConnected(isOk);
        }
        if (isOk) {
          const restoredBroker = data.savedBroker || data.activeBroker || broker;
          setDeletedBrokers((prev) => {
            const next = prev.filter((b) => b !== restoredBroker && b !== broker);
            if (auth.currentUser) {
              try {
                window.localStorage.setItem(
                  `laxmiai_deleted_brokers_${auth.currentUser.uid}`,
                  JSON.stringify(next)
                );
              } catch {
                // ignore
              }
            }
            return next;
          });
          if (data.encryptedEnvelope) {
            await persistBrokerEnvelopeToVault(data.encryptedEnvelope, !data.savedOnly);
          }
          if (typeof data.inrAvailable === 'number' && !data.savedOnly) {
            setInrWalletBalance(Number(data.inrAvailable) || 0);
          }
          if (Array.isArray(data.tradeHistory) && !data.savedOnly) {
            setRealTradeHistory(data.tradeHistory);
          }
          setBrokerMessage(data.message || null);
        } else if (!autoCheckOnly) {
          setBrokerMessage(data.message || data.error || 'Verification failed.');
        }
        return isOk;
      } catch (err) {
        if (!autoCheckOnly) {
          setBrokerMessage(
            err instanceof Error ? err.message : 'Unable to reach broker verification endpoint.'
          );
        }
        return false;
      } finally {
        setConnectingBroker(false);
      }
    },
    [authFetch, deletedBrokers, persistBrokerEnvelopeToVault]
  );

  const activateSavedBroker = useCallback(
    async (broker: BrokerProvider): Promise<boolean> => {
      if (!auth.currentUser) return false;
      setConnectingBroker(true);
      setBrokerMessage(null);
      try {
        const resp = await authFetch('/api/broker/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ broker }),
        });
        const data = (await resp.json()) as BrokerConnectApiResponse;
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        if (!resp.ok) {
          setBrokerMessage(data.error || data.message || 'Unable to activate broker.');
          return false;
        }
        setSelectedBroker(broker);
        setBrokerConnected(true);
        await syncActiveFlagInVault(broker);
        if (typeof data.inrAvailable === 'number') {
          setInrWalletBalance(Number(data.inrAvailable) || 0);
        }
        if (Array.isArray(data.tradeHistory)) {
          setRealTradeHistory(data.tradeHistory);
        }
        setBrokerMessage(data.message || `Activated ${getBrokerDisplayName(broker)}.`);
        return true;
      } catch (err) {
        setBrokerMessage(err instanceof Error ? err.message : 'Unable to activate broker.');
        return false;
      } finally {
        setConnectingBroker(false);
      }
    },
    [authFetch, syncActiveFlagInVault]
  );

  const deactivateBroker = useCallback(
    async (broker?: BrokerProvider): Promise<boolean> => {
      if (!auth.currentUser) return false;
      const targetBroker = broker ?? selectedBroker;
      setConnectingBroker(true);
      setBrokerMessage(null);
      try {
        const resp = await authFetch('/api/broker/deactivate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ broker: targetBroker }),
        });
        const data = (await resp.json()) as BrokerConnectApiResponse;
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        if (!resp.ok) {
          setBrokerMessage(data.error || data.message || 'Unable to deactivate broker.');
          return false;
        }
        await syncActiveFlagInVault(null);
        setBrokerConnected(false);
        setBrokerMessage(
          data.message ||
            `${getBrokerDisplayName(targetBroker)} deactivated to Standby. Your API key stays permanently saved.`
        );
        return true;
      } catch (err) {
        setBrokerMessage(err instanceof Error ? err.message : 'Unable to deactivate broker.');
        return false;
      } finally {
        setConnectingBroker(false);
      }
    },
    [authFetch, selectedBroker, syncActiveFlagInVault]
  );

  const testBrokerConnection = useCallback(
    async (broker: BrokerProvider): Promise<BrokerTestResult> => {
      if (!auth.currentUser) {
        return { ok: false, broker, message: 'Sign in required to test broker connection.' };
      }
      setTestingBroker(broker);
      try {
        const resp = await authFetch('/api/broker/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ broker }),
        });
        const data = (await resp.json()) as {
          ok?: boolean;
          latencyMs?: number;
          accountHolder?: string;
          inrAvailable?: number;
          totalPortfolioInr?: number;
          openPositionsCount?: number;
          savedBrokers?: SavedBrokerSummary[];
          message?: string;
          error?: string;
        };
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        const result: BrokerTestResult = {
          ok: Boolean(resp.ok && data.ok),
          broker,
          latencyMs: data.latencyMs,
          accountHolder: data.accountHolder,
          inrAvailable: data.inrAvailable,
          totalPortfolioInr: data.totalPortfolioInr,
          openPositionsCount: data.openPositionsCount,
          message:
            data.message ||
            data.error ||
            (resp.ok ? `${getBrokerDisplayName(broker)} connection healthy.` : 'Connection test failed.'),
        };
        setBrokerTestResults((prev) => ({ ...prev, [broker]: result }));
        return result;
      } catch (err) {
        const result: BrokerTestResult = {
          ok: false,
          broker,
          message: err instanceof Error ? err.message : 'Network error testing broker connection.',
        };
        setBrokerTestResults((prev) => ({ ...prev, [broker]: result }));
        return result;
      } finally {
        setTestingBroker(null);
      }
    },
    [authFetch]
  );

  const refreshBrokerData = useCallback(async () => {
    if (!auth.currentUser) return;
    setConnectingBroker(true);
    setBrokerMessage(null);
    try {
      const resp = await authFetch('/api/broker/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await resp.json()) as BrokerConnectApiResponse;
      if (!resp.ok) {
        setBrokerMessage(data.error || 'Unable to refresh live broker data.');
        return;
      }
      setBrokerConnected(true);
      setInrWalletBalance(Number(data.inrAvailable) || 0);
      if (Array.isArray(data.tradeHistory)) {
        setRealTradeHistory(data.tradeHistory);
      }
      setBrokerMessage('Live wallet balances, positions & trade fills refreshed.');
    } catch (err) {
      setBrokerMessage(err instanceof Error ? err.message : 'Unable to refresh broker data.');
    } finally {
      setConnectingBroker(false);
    }
  }, [authFetch]);

  const disconnectBroker = useCallback(
    async (broker?: BrokerProvider, permanentDelete = true) => {
      if (!auth.currentUser) return;
      const uid = auth.currentUser.uid;
      const targetBroker = broker ?? selectedBroker;
      setConnectingBroker(true);

      // Optimistically wipe client vault state & suppress env-default fallback immediately
      if (permanentDelete) {
        setDeletedBrokers((prev) => {
          const next = prev.includes(targetBroker) ? prev : [...prev, targetBroker];
          try {
            window.localStorage.setItem(`laxmiai_deleted_brokers_${uid}`, JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
        setStoredVaultDocs((prev) => prev.filter((v) => v.broker !== targetBroker));
        setSavedBrokers((prev) =>
          prev.map((item) =>
            item.broker === targetBroker
              ? {
                  ...item,
                  hasSavedCreds: false,
                  source: 'none',
                  maskedKey: '',
                  isActive: false,
                  verified: false,
                  permissions: [],
                  healthStatus: 'Disconnected',
                  lastVerifiedAt: null,
                }
              : item
          )
        );
        setBrokerTestResults((prev) => {
          const next = { ...prev };
          delete next[targetBroker];
          return next;
        });
      }

      try {
        const resp = await authFetch('/api/broker/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ broker: targetBroker }),
        });
        const data = (await resp.json()) as BrokerConnectApiResponse;
        if (Array.isArray(data.savedBrokers)) {
          setSavedBrokers(data.savedBrokers);
        }
        if (permanentDelete) {
          const targetVaultId = `${uid}_${targetBroker}`;
          if (storedVaultDocsRef.current.some((d) => d.id === targetVaultId)) {
            await deleteDoc(doc(db, 'brokerVault', targetVaultId)).catch(() => {});
          }
        } else {
          await syncActiveFlagInVault(null);
        }

        const wasActive =
          !broker ||
          targetBroker === selectedBroker ||
          (autoPilot?.brokerVerified && autoPilot.activeBroker === targetBroker);

        if (wasActive) {
          setBrokerConnected(false);
          setInrWalletBalance(0);
          setRealTradeHistory([]);
          setAutoPilot((prev) =>
            prev && prev.activeBroker === targetBroker
              ? {
                  ...prev,
                  brokerVerified: false,
                  running: false,
                  engineStatus: 'Stopped',
                  maskedApiKey: '',
                  accountHolder: '',
                  accountEmail: '',
                  inrWalletBalance: 0,
                  inrLockedBalance: 0,
                  totalPortfolioInr: 0,
                  holdings: [],
                  brokerOpenPositions: [],
                }
              : prev
          );
          setBrokerMessage(
            permanentDelete
              ? `${getBrokerDisplayName(targetBroker)} API key permanently deleted. Click Add New Key anytime to reconnect.`
              : `${getBrokerDisplayName(targetBroker)} disconnected.`
          );
        } else {
          setBrokerMessage(
            permanentDelete
              ? `${getBrokerDisplayName(targetBroker)} API key permanently deleted. Click Add New Key anytime to reconnect.`
              : data.message || `Removed saved ${getBrokerDisplayName(targetBroker)} keys.`
          );
        }
      } finally {
        setConnectingBroker(false);
      }
    },
    [authFetch, autoPilot?.activeBroker, autoPilot?.brokerVerified, selectedBroker, syncActiveFlagInVault]
  );

  // Startup broker restoration is handled cleanly by:
  // (1) Server-side persistent encrypted vault auto-verify in /api/autopilot/status, and
  // (2) Firestore /brokerVault hydration in /api/broker/hydrate once storedVaultDocs arrives.
  // This avoids premature autoCheck race conditions that could invalidate saved keys on reopen.

  // 7. Persist Server-Executed Real Trades into Firestore Atomically
  // IMPORTANT: Never call getDoc() on a non-existent /positions or /sessions document —
  // Firestore security rules evaluate existing().userId on get, which rejects resource==null.
  // Instead, reconcile against our live owner-scoped onSnapshot caches (sessionsRef/positionsRef).
  const persistPendingEvents = useCallback(
    async (events: PendingLedgerSyncEvent[]) => {
      if (!auth.currentUser || syncingEventsRef.current || events.length === 0) return;
      if (!sessionsLoadedRef.current || !positionsLoadedRef.current) return;

      syncingEventsRef.current = true;
      const uid = auth.currentUser.uid;
      const ackedIds: string[] = [];

      const clampFinite = (val: unknown, min: number, max: number, fallback = min): number => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
      };

      const sessionMap = new Map<string, TradingSessionDoc>(
        sessionsRef.current.map((s) => [s.id, { ...s }])
      );
      const positionMap = new Map<string, { status: 'OPEN' | 'CLOSED' }>(
        positionsRef.current.map((p) => [p.id, { status: p.status }])
      );

      try {
        for (const ev of events) {
          if (processedEventIdsRef.current.has(ev.eventId)) {
            ackedIds.push(ev.eventId);
            continue;
          }

          const sessionId = String(ev.sessionId || '').trim();
          const positionId = String(ev.positionId || '').trim();
          if (
            !sessionId ||
            !positionId ||
            sessionId.length > BLUEPRINT_LIMITS.MAX_ID_LEN ||
            positionId.length > BLUEPRINT_LIMITS.MAX_ID_LEN ||
            !BLUEPRINT_LIMITS.ID_REGEX.test(sessionId) ||
            !BLUEPRINT_LIMITS.ID_REGEX.test(positionId)
          ) {
            processedEventIdsRef.current.add(ev.eventId);
            ackedIds.push(ev.eventId);
            continue;
          }

          const sData = sessionMap.get(sessionId);
          if (!sData) {
            // Session does not exist for this user (stale backend event) — ack to stop infinite retries
            processedEventIdsRef.current.add(ev.eventId);
            ackedIds.push(ev.eventId);
            continue;
          }
          // For OPEN_BUY, skip if the parent session is already CLOSED.
          // For CLOSE_SELL (including broker-truth ghost reconciliation), STILL close the position doc even if the parent session was already archived as CLOSED!
          if (sData.status === 'CLOSED' && ev.kind !== 'CLOSE_SELL') {
            processedEventIdsRef.current.add(ev.eventId);
            ackedIds.push(ev.eventId);
            continue;
          }

          const cleanPair = sanitizePair(ev.pair);
          const sessRef = doc(db, 'sessions', sessionId);
          const posRef = doc(db, 'positions', positionId);
          const ledgerRef = doc(collection(db, 'capitalEntries'));
          const batch = writeBatch(db);

          if (ev.kind === 'OPEN_BUY') {
            if (!positionMap.has(positionId)) {
              const safeQty = clampFinite(
                Number(clampFinite(ev.quantity, 0.00000001, 1_000_000_000).toFixed(8)),
                0.00000001,
                1_000_000_000
              );
              const safeEntryPrice = round2(clampFinite(ev.entryPriceInr, 0.01, 1_000_000_000));
              const safeGrossBuy = round2(clampFinite(ev.grossBuyInr, 0.01, 1_000_000_000));
              const safeBuyFeeGst = round2(clampFinite(ev.buyFeeGstInr, 0, 100_000_000, 0));
              const safeStopLoss = round2(clampFinite(ev.stopLossInr, 0.01, 1_000_000_000));
              const safeTargetPrice = round2(clampFinite(ev.targetPriceInr, 0.01, 1_000_000_000));
              const totalOutflow = round2(safeGrossBuy + safeBuyFeeGst);

              const nextAvailCash = round2(
                clampFinite((Number(sData.availableCashInr) || 0) - totalOutflow, 0, 1_000_000_000, 0)
              );
              const nextTotalFees = round2(
                clampFinite((Number(sData.totalFeesGstInr) || 0) + safeBuyFeeGst, 0, 1_000_000_000, 0)
              );

              const strategyLabel = String(ev.strategyUsed || 'LaxmiAI Quant');
              const orderRefSuffix = String(ev.brokerOrderId || 'LIVE').slice(-8);
              const brokerLabel = String(ev.brokerLabel || 'Broker');

              const directionVal: 'LONG' | 'SHORT' = ev.direction === 'SHORT' ? 'SHORT' : 'LONG';

              batch.set(posRef, {
                userId: uid,
                sessionId,
                pair: cleanPair,
                direction: directionVal,
                quantity: safeQty,
                entryPriceInr: safeEntryPrice,
                grossBuyInr: safeGrossBuy,
                buyFeeGstInr: safeBuyFeeGst,
                stopLossInr: safeStopLoss,
                targetPriceInr: safeTargetPrice,
                exitPriceInr: 0,
                sellFeeGstInr: 0,
                sellTdsInr: 0,
                netRealizedPnlInr: 0,
                status: 'OPEN',
                strategyTag: sanitizeString(
                  `${strategyLabel.slice(0, 38)} #${orderRefSuffix}`,
                  BLUEPRINT_LIMITS.MAX_STRATEGY_TAG_LEN,
                  'LaxmiAI Quant'
                ),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });

              batch.update(sessRef, {
                availableCashInr: nextAvailCash,
                totalFeesGstInr: nextTotalFees,
                updatedAt: serverTimestamp(),
              });

              batch.set(ledgerRef, {
                userId: uid,
                sessionId,
                entryType: 'SPOT_BUY',
                pair: cleanPair,
                grossAmountInr: safeGrossBuy,
                feeGstInr: safeBuyFeeGst,
                tdsInr: 0,
                netAmountInr: round2(clampFinite(-totalOutflow, -1_000_000_000, 1_000_000_000, 0)),
                note: sanitizeString(
                  `${brokerLabel} ${directionVal === 'SHORT' ? 'SELL / SHORT' : 'BUY / LONG'} ${cleanPair} · ${strategyLabel.slice(0, 52)}`,
                  BLUEPRINT_LIMITS.MAX_NOTE_LEN,
                  `Auto ${directionVal} ${cleanPair}`
                ),
                createdAt: serverTimestamp(),
              });

              await batch.commit();

              // Keep local maps synchronized in case a CLOSE_SELL arrives in the same batch
              sData.availableCashInr = nextAvailCash;
              sData.totalFeesGstInr = nextTotalFees;
              positionMap.set(positionId, { status: 'OPEN' });
            }
          } else if (ev.kind === 'CLOSE_SELL') {
            const existingPos = positionMap.get(positionId);
            if (existingPos && existingPos.status === 'OPEN') {
              const safeExitPrice = round2(clampFinite(ev.exitPriceInr, 0.01, 1_000_000_000));
              const safeGrossSell = round2(clampFinite(ev.grossSellInr, 0, 1_000_000_000, 0));
              const safeSellFeeGst = round2(clampFinite(ev.sellFeeGstInr, 0, 100_000_000, 0));
              const safeSellTds = round2(clampFinite(ev.sellTdsInr, 0, 100_000_000, 0));
              const safeNetRealized = round2(
                clampFinite(ev.netRealizedPnlInr, -1_000_000_000, 1_000_000_000, 0)
              );
              const netInflow = round2(safeGrossSell - safeSellFeeGst - safeSellTds);

              const nextAvailCash = round2(
                clampFinite((Number(sData.availableCashInr) || 0) + netInflow, 0, 1_000_000_000, 0)
              );
              const nextConfirmed = round2(
                clampFinite(
                  (Number(sData.confirmedNetPnlInr) || 0) + safeNetRealized,
                  -1_000_000_000,
                  1_000_000_000,
                  0
                )
              );
              const nextTotalFees = round2(
                clampFinite((Number(sData.totalFeesGstInr) || 0) + safeSellFeeGst, 0, 1_000_000_000, 0)
              );
              const nextTotalTds = round2(
                clampFinite((Number(sData.totalTdsInr) || 0) + safeSellTds, 0, 1_000_000_000, 0)
              );
              const nextTrades = Math.min(
                1_000_000,
                Math.max(0, Math.trunc(Number(sData.tradesCount) || 0) + 1)
              );
              const nextWins = Math.min(
                nextTrades,
                Math.max(0, Math.trunc(Number(sData.winsCount) || 0) + (safeNetRealized > 0 ? 1 : 0))
              );
              const nextStatus: TradingSessionDoc['status'] = ev.sessionTargetReached
                ? 'TARGET_REACHED'
                : sData.status === 'TARGET_REACHED'
                  ? 'TARGET_REACHED'
                  : 'ACTIVE';
              const brokerLabel = String(ev.brokerLabel || 'Broker');

              batch.update(posRef, {
                exitPriceInr: safeExitPrice,
                sellFeeGstInr: safeSellFeeGst,
                sellTdsInr: safeSellTds,
                netRealizedPnlInr: safeNetRealized,
                status: 'CLOSED',
                updatedAt: serverTimestamp(),
              });

              if (sData.status !== 'CLOSED') {
                batch.update(sessRef, {
                  availableCashInr: nextAvailCash,
                  confirmedNetPnlInr: nextConfirmed,
                  totalFeesGstInr: nextTotalFees,
                  totalTdsInr: nextTotalTds,
                  tradesCount: nextTrades,
                  winsCount: nextWins,
                  status: nextStatus,
                  updatedAt: serverTimestamp(),
                });
              }

              batch.set(ledgerRef, {
                userId: uid,
                sessionId,
                entryType: 'RECONCILED_SELL',
                pair: cleanPair,
                grossAmountInr: safeGrossSell,
                feeGstInr: safeSellFeeGst,
                tdsInr: safeSellTds,
                netAmountInr: safeNetRealized,
                note: sanitizeString(
                  `${brokerLabel} SELL ${cleanPair} · Net ₹${safeNetRealized.toFixed(2)}${
                    ev.exitReason ? ` · ${ev.exitReason}` : ''
                  }`,
                  BLUEPRINT_LIMITS.MAX_NOTE_LEN,
                  `Auto SELL ${cleanPair}`
                ),
                createdAt: serverTimestamp(),
              });

              await batch.commit();

              if (sData.status !== 'CLOSED') {
                sData.availableCashInr = nextAvailCash;
                sData.confirmedNetPnlInr = nextConfirmed;
                sData.totalFeesGstInr = nextTotalFees;
                sData.totalTdsInr = nextTotalTds;
                sData.tradesCount = nextTrades;
                sData.winsCount = nextWins;
                sData.status = nextStatus;
              }
              positionMap.set(positionId, { status: 'CLOSED' });
            }
          }

          processedEventIdsRef.current.add(ev.eventId);
          ackedIds.push(ev.eventId);
        }

        if (ackedIds.length > 0 && auth.currentUser) {
          await authFetch('/api/autopilot/ack-events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ eventIds: ackedIds }),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'positions');
      } finally {
        syncingEventsRef.current = false;
      }
    },
    [authFetch]
  );

  // 7b. Persist Server-Captured Learning Snapshots, Learned Patterns & Reflection Rules into Owner-Only Firestore
  const persistPendingLearningData = useCallback(
    async (
      pendingSnaps: LearningSnapshotRecord[],
      pendingPats: LearnedPatternRecord[],
      pendingRefs: TradeReflectionRule[] = []
    ) => {
      if (!auth.currentUser || syncingLearningRef.current) return;
      if (pendingSnaps.length === 0 && pendingPats.length === 0 && pendingRefs.length === 0) return;

      syncingLearningRef.current = true;
      const uid = auth.currentUser.uid;
      const ackSnapIds: string[] = [];
      const ackPatIds: string[] = [];
      const ackRefIds: string[] = [];

      const clamp = (val: unknown, min: number, max: number, fb = min): number => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fb;
        return Math.min(max, Math.max(min, n));
      };

      const existingSnapIds = new Set(learningSnapshotsRef.current.map((s) => s.id));
      const existingPatIds = new Set(learnedPatternsRef.current.map((p) => p.id));
      const existingRefIds = new Set(tradeReflectionsRef.current.map((r) => r.id));

      try {
        for (const s of pendingSnaps) {
          const docId = String(s.id || '').trim();
          if (!docId || !BLUEPRINT_LIMITS.ID_REGEX.test(docId) || docId.length > BLUEPRINT_LIMITS.MAX_ID_LEN) {
            ackSnapIds.push(s.id);
            continue;
          }
          if (!existingSnapIds.has(docId)) {
            const safeRegime =
              s.marketRegime === 'Trending' ||
              s.marketRegime === 'Sideways' ||
              s.marketRegime === 'High Volatility' ||
              s.marketRegime === 'Breakout'
                ? s.marketRegime
                : 'Trending';
            const safeEma =
              s.emaAlignment === 'BULLISH_STACK' ||
              s.emaAlignment === 'BEARISH_STACK' ||
              s.emaAlignment === 'NEUTRAL_FLAT'
                ? s.emaAlignment
                : 'NEUTRAL_FLAT';
            await setDoc(doc(db, 'learningSnapshots', docId), {
              userId: uid,
              pair: sanitizePair(s.pair),
              broker: s.broker === 'delta_india' ? 'delta_india' : 'coindcx',
              marketType:
                s.marketType === 'FUTURES' || s.marketType === 'OPTIONS' ? s.marketType : 'SPOT',
              outcomeKind:
                s.outcomeKind === 'PAPER_TRADE' || s.outcomeKind === 'REJECTED_SETUP'
                  ? s.outcomeKind
                  : 'COMPLETED_TRADE',
              marketRegime: safeRegime,
              strategyUsed: sanitizeString(s.strategyUsed, 80, 'LaxmiAI Quant'),
              rsi14: round2(clamp(s.rsi14, 0, 100, 50)),
              macdHist: round2(clamp(s.macdHist, -100_000_000, 100_000_000, 0)),
              emaAlignment: safeEma,
              volumeRatio: round2(clamp(s.volumeRatio, 0, 1000, 1)),
              spreadPct: round2(clamp(s.spreadPct, 0, 100, 0)),
              atrPct: round2(clamp(s.atrPct, 0, 100, 0)),
              confluenceScore: Math.round(clamp(s.confluenceScore, 0, 100, 50)),
              hourIst: Math.trunc(clamp(s.hourIst, 0, 23, 0)),
              timeBucketIst: sanitizeString(s.timeBucketIst, 32, 'IST Morning'),
              entryQuality: sanitizeString(s.entryQuality, 40, 'Constructive'),
              holdDurationSec: Math.trunc(clamp(s.holdDurationSec, 0, 31_536_000, 0)),
              feesInr: round2(clamp(s.feesInr, 0, 100_000_000, 0)),
              netPnlInr: round2(clamp(s.netPnlInr, -1_000_000_000, 1_000_000_000, 0)),
              maxDrawdownPct: round2(clamp(s.maxDrawdownPct, 0, 100, 0)),
              exitReason: sanitizeString(s.exitReason, 140, 'Closed'),
              recordedAtMs: Math.trunc(clamp(s.recordedAtMs, 1, 4_102_444_800_000, Date.now())),
              createdAt: serverTimestamp(),
            }).catch(() => {});
            existingSnapIds.add(docId);
          }
          ackSnapIds.push(s.id);
        }

        for (const p of pendingPats) {
          const docId = String(p.id || '').trim();
          if (!docId || !BLUEPRINT_LIMITS.ID_REGEX.test(docId) || docId.length > BLUEPRINT_LIMITS.MAX_ID_LEN) {
            ackPatIds.push(p.id);
            continue;
          }
          const sampleCount = Math.trunc(clamp(p.sampleCount, 1, 1_000_000, 1));
          const backtestVerified = Boolean(p.backtestVerified);
          // Strictly enforce anti-overfitting minimum sample guardrail before persisting LIVE_PROMOTED
          const promotedToLive = Boolean(p.promotedToLive) && sampleCount >= 10 && backtestVerified;
          const status = promotedToLive ? 'LIVE_PROMOTED' : 'OBSERVING';
          const confidenceDelta = promotedToLive ? Math.round(clamp(p.confidenceDelta, -25, 25, 0)) : 0;
          const sizeMultiplier = promotedToLive ? round2(clamp(p.sizeMultiplier, 0.25, 1.5, 1)) : 1;

          const safeMarketType =
            p.marketType === 'SPOT' ||
            p.marketType === 'FUTURES' ||
            p.marketType === 'OPTIONS' ||
            p.marketType === 'ALL'
              ? p.marketType
              : 'ALL';
          const safeRegime =
            p.marketRegime === 'Trending' ||
            p.marketRegime === 'Sideways' ||
            p.marketRegime === 'High Volatility' ||
            p.marketRegime === 'Breakout' ||
            p.marketRegime === 'ALL'
              ? p.marketRegime
              : 'ALL';

          const mutablePayload = {
            category: p.category === 'LOSING_TRAP' ? 'LOSING_TRAP' : 'WINNING',
            status,
            promotedToLive,
            backtestVerified,
            title: sanitizeString(p.title, 100, 'Learned Pattern'),
            summary: sanitizeString(p.summary, 240, 'Pattern cluster under observation.'),
            marketType: safeMarketType,
            marketRegime: safeRegime,
            pairFilter: sanitizeString(p.pairFilter, 36, 'ALL'),
            timeBucketIst: sanitizeString(p.timeBucketIst, 32, 'ALL'),
            sampleCount,
            liveTradesCount: Math.trunc(clamp(p.liveTradesCount, 0, 1_000_000, 0)),
            paperTradesCount: Math.trunc(clamp(p.paperTradesCount, 0, 1_000_000, 0)),
            winRatePct: round2(clamp(p.winRatePct, 0, 100, 0)),
            avgNetPnlInr: round2(clamp(p.avgNetPnlInr, -1_000_000_000, 1_000_000_000, 0)),
            totalNetPnlInr: round2(clamp(p.totalNetPnlInr, -1_000_000_000, 1_000_000_000, 0)),
            avgMaxDrawdownPct: round2(clamp(p.avgMaxDrawdownPct, 0, 100, 0)),
            confidenceDelta,
            sizeMultiplier,
            aiProviderLabel: sanitizeString(p.aiProviderLabel, 60, 'LaxmiAI Pattern Engine'),
            lastTrainedAtMs: Math.trunc(clamp(p.lastTrainedAtMs, 1, 4_102_444_800_000, Date.now())),
            updatedAt: serverTimestamp(),
          };

          const patRef = doc(db, 'learnedPatterns', docId);
          if (existingPatIds.has(docId)) {
            await updateDoc(patRef, mutablePayload).catch(async () => {
              await setDoc(patRef, {
                userId: uid,
                signatureKey: sanitizeString(p.signatureKey, 120, docId),
                ...mutablePayload,
                createdAt: serverTimestamp(),
              }).catch(() => {});
            });
          } else {
            await setDoc(patRef, {
              userId: uid,
              signatureKey: sanitizeString(p.signatureKey, 120, docId),
              ...mutablePayload,
              createdAt: serverTimestamp(),
            }).catch(async () => {
              await updateDoc(patRef, mutablePayload).catch(() => {});
            });
            existingPatIds.add(docId);
          }
          ackPatIds.push(p.id);
        }

        const ALLOWED_MISTAKE_CATEGORIES = new Set([
          'PREMATURE_SHORTING',
          'LOW_VOLUME_FALSE_BREAKOUT',
          'COUNTER_BTC_TREND',
          'SIDEWAYS_CHOP_WHIPSAW',
          'OVEREXTENDED_CHASE',
          'POOR_RISK_REWARD',
          'RESISTANCE_REJECTION_LOSS',
          'GENERAL_STOP_OUT',
          'PROVEN_TREND_CONTINUATION',
          'HIGH_VOLUME_BREAKOUT',
          'VWAP_PULLBACK_WIN',
          'CONFIRMED_BEARISH_BREAKDOWN',
          'EARLY_PROFIT_LOCK_WIN',
        ]);

        for (const r of pendingRefs) {
          const docId = String(r.id || '').trim();
          if (!docId || !BLUEPRINT_LIMITS.ID_REGEX.test(docId) || docId.length > BLUEPRINT_LIMITS.MAX_ID_LEN) {
            ackRefIds.push(r.id);
            continue;
          }
          const safeCategory = ALLOWED_MISTAKE_CATEGORIES.has(r.mistakeCategory)
            ? r.mistakeCategory
            : r.ruleType === 'REWARD'
              ? 'PROVEN_TREND_CONTINUATION'
              : 'GENERAL_STOP_OUT';
          const safeRegime =
            r.marketRegime === 'Trending' ||
            r.marketRegime === 'Sideways' ||
            r.marketRegime === 'High Volatility' ||
            r.marketRegime === 'Breakout'
              ? r.marketRegime
              : 'Trending';
          const mutableRefPayload = {
            ruleType: r.ruleType === 'REWARD' ? 'REWARD' : 'PENALTY',
            mistakeCategory: safeCategory,
            direction: r.direction === 'SHORT' ? 'SHORT' : 'LONG',
            pair: sanitizePair(r.pair),
            baseAsset: sanitizeString(r.baseAsset, 20, 'BTC'),
            marketType:
              r.marketType === 'FUTURES' || r.marketType === 'OPTIONS' ? r.marketType : 'SPOT',
            marketRegime: safeRegime,
            strategyUsed: sanitizeString(r.strategyUsed, 80, 'LaxmiAI Quant'),
            btcTrendAtEntry:
              r.btcTrendAtEntry === 'BULLISH' || r.btcTrendAtEntry === 'BEARISH'
                ? r.btcTrendAtEntry
                : 'NEUTRAL',
            rsiAtEntry: round2(clamp(r.rsiAtEntry, 0, 100, 50)),
            volumeRatioAtEntry: round2(clamp(r.volumeRatioAtEntry, 0, 1000, 1)),
            trustWeightDelta: Math.round(clamp(r.trustWeightDelta, -30, 15, 0)),
            occurrences: Math.trunc(clamp(r.occurrences, 1, 100_000, 1)),
            avgNetPnlInr: round2(clamp(r.avgNetPnlInr, -1_000_000_000, 1_000_000_000, 0)),
            lastNetPnlInr: round2(clamp(r.lastNetPnlInr, -1_000_000_000, 1_000_000_000, 0)),
            diagnosis: sanitizeString(r.diagnosis, 240, 'Post-trade reflection recorded.'),
            exitReason: sanitizeString(r.exitReason, 140, 'Closed'),
            activeBlockUntilMs: Math.trunc(clamp(r.activeBlockUntilMs, 0, 4_102_444_800_000, 0)),
            recordedAtMs: Math.trunc(clamp(r.recordedAtMs, 1, 4_102_444_800_000, Date.now())),
            updatedAt: serverTimestamp(),
          };
          const refDoc = doc(db, 'tradeReflections', docId);
          if (existingRefIds.has(docId)) {
            await updateDoc(refDoc, mutableRefPayload).catch(async () => {
              await setDoc(refDoc, {
                userId: uid,
                signatureKey: sanitizeString(r.signatureKey, 120, docId),
                ...mutableRefPayload,
                createdAt: serverTimestamp(),
              }).catch(() => {});
            });
          } else {
            await setDoc(refDoc, {
              userId: uid,
              signatureKey: sanitizeString(r.signatureKey, 120, docId),
              ...mutableRefPayload,
              createdAt: serverTimestamp(),
            }).catch(async () => {
              await updateDoc(refDoc, mutableRefPayload).catch(() => {});
            });
            existingRefIds.add(docId);
          }
          ackRefIds.push(r.id);
        }

        if (
          (ackSnapIds.length > 0 || ackPatIds.length > 0 || ackRefIds.length > 0) &&
          auth.currentUser
        ) {
          await authFetch('/api/learning/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              snapshotIds: ackSnapIds,
              patternIds: ackPatIds,
              reflectionIds: ackRefIds,
            }),
          }).catch(() => {});
        }
      } finally {
        syncingLearningRef.current = false;
      }
    },
    [authFetch]
  );

  // 8. Poll Real-Time Autonomous Engine State & Broker Truth Sync every 4s
  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;

    const poll = async () => {
      if (!auth.currentUser || cancelled) return;
      try {
        // Send ALL Firestore OPEN positions (across current & any prior sessions) so the backend reconciles any ghost OPEN doc directly against live Broker API truth
        const openPositions = positions.filter((p) => p.status === 'OPEN');
        const hydratedOpenPositions = openPositions.map((openPos) => ({
          positionId: openPos.id,
          sessionId: openPos.sessionId,
          brokerOrderId: openPos.strategyTag,
          broker: selectedBroker,
          pair: openPos.pair,
          direction: openPos.direction === 'SHORT' ? 'SHORT' : 'LONG',
          quantity: openPos.quantity,
          entryPriceInr: openPos.entryPriceInr,
          grossBuyInr: openPos.grossBuyInr,
          buyFeeGstInr: openPos.buyFeeGstInr,
          stopLossInr: openPos.stopLossInr,
          targetPriceInr: openPos.targetPriceInr,
          strategyUsed: openPos.strategyTag,
          confluenceScore: 75,
          openedAt: openPos.createdAt?.toMillis?.() ?? Date.now(),
        }));

        const resp = await authFetch('/api/autopilot/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            executionMode,
            killSwitchActive: riskConfig?.killSwitchActive ?? false,
            deletedBrokers,
            hydrateSession: activeSession
              ? {
                  sessionId: activeSession.id,
                  investmentInr: activeSession.allocatedCapitalInr,
                  profitTargetInr: activeSession.netProfitTargetInr,
                  confirmedNetPnlInr: activeSession.confirmedNetPnlInr,
                  isActive: activeSession.status === 'ACTIVE',
                }
              : undefined,
            hydrateOpenPosition: hydratedOpenPositions[0] ?? null,
            hydrateOpenPositions: hydratedOpenPositions,
          }),
        });

        if (!resp.ok || cancelled) return;
        const payload = (await resp.json()) as AutoPilotStatusPayload;
        setAutoPilot(payload);
        setEnvSecretsAvailable(payload.envSecretsAvailable);
        setBrokerConnected(payload.brokerVerified);
        setExtraProfitMode(Boolean(payload.extraProfitMode));
        if (Array.isArray(payload.savedBrokers)) {
          setSavedBrokers(payload.savedBrokers);
          // If server restarted while browser stayed open, automatically re-hydrate vault envelopes into server memory
          if (
            storedVaultDocs.length > 0 &&
            !payload.savedBrokers.some((b) => b.source === 'session_vault' && b.hasSavedCreds)
          ) {
            hydratedVaultSigRef.current = '';
            void authFetch('/api/broker/hydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                entries: storedVaultDocs.map((d) => ({
                  broker: d.broker,
                  ivHex: d.ivHex,
                  authTagHex: d.authTagHex,
                  cipherHex: d.cipherHex,
                  maskedKey: d.maskedKey,
                  isActive: d.isActive,
                })),
              }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((hData: BrokerConnectApiResponse | null) => {
                if (hData && Array.isArray(hData.savedBrokers)) {
                  setSavedBrokers(hData.savedBrokers);
                }
              })
              .catch(() => null);
          }
        }
        if (payload.brokerVerified) {
          setInrWalletBalance(payload.inrWalletBalance);
          setSelectedBroker(payload.activeBroker);
        }

        if (payload.pendingEvents && payload.pendingEvents.length > 0) {
          await persistPendingEvents(payload.pendingEvents);
        }
        if (
          (payload.pendingLearningSnapshots && payload.pendingLearningSnapshots.length > 0) ||
          (payload.pendingLearnedPatterns && payload.pendingLearnedPatterns.length > 0) ||
          (payload.pendingTradeReflections && payload.pendingTradeReflections.length > 0)
        ) {
          await persistPendingLearningData(
            payload.pendingLearningSnapshots ?? [],
            payload.pendingLearnedPatterns ?? [],
            payload.pendingTradeReflections ?? []
          );
        }
      } catch {
        // Ignore transient network hiccup
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 2_500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    authReady,
    user,
    authFetch,
    activeSession,
    positions,
    executionMode,
    riskConfig?.killSwitchActive,
    selectedBroker,
    storedVaultDocs,
    deletedBrokers,
    persistPendingEvents,
    persistPendingLearningData,
  ]);

  const effectiveSavedBrokers = useMemo<SavedBrokerSummary[]>(() => {
    const allBrokers: BrokerProvider[] = ['coindcx', 'delta_india'];
    return allBrokers.map((brokerId) => {
      const serverItem = savedBrokers.find((b) => b.broker === brokerId);
      const vaultDoc = storedVaultDocs.find((v) => v.broker === brokerId);
      const isDeleted = deletedBrokers.includes(brokerId);

      // If user explicitly deleted this broker and has not saved a new vault key, keep it strictly Disconnected / Not Configured
      if (isDeleted && !vaultDoc && serverItem?.source !== 'session_vault') {
        return {
          broker: brokerId,
          label: serverItem?.label || getBrokerDisplayName(brokerId),
          hasSavedCreds: false,
          source: 'none',
          maskedKey: '',
          isActive: false,
          verified: false,
          supportedMarkets:
            serverItem?.supportedMarkets ||
            (brokerId === 'coindcx' ? ['Spot'] : ['Perpetual Futures', 'Options']),
          permissions: [],
          healthStatus: 'Disconnected',
          lastVerifiedAt: null,
          lastBalanceInr: null,
        };
      }

      const envHas =
        !isDeleted &&
        (brokerId === 'coindcx' ? envSecretsAvailable.coindcx : envSecretsAvailable.delta);
      const hasSavedCreds = Boolean(serverItem?.hasSavedCreds || vaultDoc || envHas);
      const isActive = Boolean(
        hasSavedCreds &&
          ((serverItem?.isActive && brokerConnected) ||
            (!serverItem && vaultDoc?.isActive && brokerConnected))
      );
      const maskedKey =
        serverItem?.maskedKey || vaultDoc?.maskedKey || (envHas ? '••••ENV' : '');
      const source: 'session_vault' | 'env_secret' | 'none' = vaultDoc
        ? 'session_vault'
        : serverItem?.source && serverItem.source !== 'none'
          ? serverItem.source
          : envHas
            ? 'env_secret'
            : 'none';
      const testedBalance = brokerTestResults[brokerId]?.ok
        ? brokerTestResults[brokerId]?.inrAvailable
        : undefined;
      const lastBalanceInr = hasSavedCreds
        ? isActive
          ? autoPilot?.inrWalletBalance ?? inrWalletBalance
          : typeof testedBalance === 'number'
            ? testedBalance
            : typeof serverItem?.lastBalanceInr === 'number'
              ? serverItem.lastBalanceInr
              : null
        : null;
      return {
        broker: brokerId,
        label: serverItem?.label || getBrokerDisplayName(brokerId),
        hasSavedCreds,
        source,
        maskedKey,
        isActive,
        verified: Boolean(hasSavedCreds && (serverItem?.verified || isActive)),
        supportedMarkets:
          serverItem?.supportedMarkets ||
          (brokerId === 'coindcx' ? ['Spot'] : ['Perpetual Futures', 'Options']),
        permissions:
          serverItem?.permissions ||
          (hasSavedCreds ? ['Read Balance & Orders', 'Trade (Withdraw Disabled)'] : []),
        healthStatus: isActive
          ? serverItem?.healthStatus || 'Healthy'
          : hasSavedCreds && serverItem?.healthStatus === 'Healthy'
            ? 'Healthy'
            : 'Disconnected',
        lastVerifiedAt: hasSavedCreds ? (serverItem?.lastVerifiedAt ?? null) : null,
        lastBalanceInr,
      };
    });
  }, [
    savedBrokers,
    storedVaultDocs,
    deletedBrokers,
    envSecretsAvailable,
    brokerConnected,
    brokerTestResults,
    autoPilot?.inrWalletBalance,
    inrWalletBalance,
  ]);

  // 9. Strict Session Isolation Creation (ALWAYS provisions a clean isolated session_id starting at ₹0 P&L)
  const ensureOrUpdateSession = useCallback(
    async (
      investmentInr: number,
      profitTargetInr: number,
      _forceNewCycle: boolean
    ): Promise<{ id: string; confirmedNetPnlInr: number }> => {
      if (!user) throw new Error('Sign in required.');
      const cap = round2(Math.min(1_000_000_000, Math.max(0.01, investmentInr)));
      const tgt = round2(Math.min(1_000_000_000, Math.max(0.01, profitTargetInr)));
      const brokerLabel = getBrokerDisplayName(effectiveBroker);

      // Archive all prior non-CLOSED sessions so their trades & realized P&L stay strictly in Trade History
      const priorOpenSessions = sessionsRef.current.filter((s) => s.status !== 'CLOSED');
      for (const prior of priorOpenSessions) {
        try {
          await updateDoc(doc(db, 'sessions', prior.id), {
            name: sanitizeString(prior.name, BLUEPRINT_LIMITS.MAX_NAME_LEN, 'Archived Session'),
            allocatedCapitalInr: round2(Math.max(0.01, Number(prior.allocatedCapitalInr) || cap)),
            availableCashInr: round2(Math.max(0, Number(prior.availableCashInr) || 0)),
            netProfitTargetInr: round2(Math.max(0.01, Number(prior.netProfitTargetInr) || tgt)),
            mode: prior.mode === 'PAPER' ? 'PAPER' : 'LIVE_SPOT',
            status: 'CLOSED',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Never allow an older legacy session document to block creating a brand-new isolated session
        }
      }

      const sessRef = doc(collection(db, 'sessions'));
      const ledgerRef = doc(collection(db, 'capitalEntries'));
      try {
        const batch = writeBatch(db);
        batch.set(sessRef, {
          userId: user.uid,
          name: sanitizeString(
            `${brokerLabel} Autonomous Session`,
            BLUEPRINT_LIMITS.MAX_NAME_LEN,
            'LaxmiAI Autonomous Session'
          ),
          allocatedCapitalInr: cap,
          availableCashInr: cap,
          netProfitTargetInr: tgt,
          confirmedNetPnlInr: 0,
          totalFeesGstInr: 0,
          totalTdsInr: 0,
          tradesCount: 0,
          winsCount: 0,
          mode: 'LIVE_SPOT',
          status: 'ACTIVE',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(ledgerRef, {
          userId: user.uid,
          sessionId: sessRef.id,
          entryType: 'ALLOCATION',
          pair: 'INR',
          grossAmountInr: cap,
          feeGstInr: 0,
          tdsInr: 0,
          netAmountInr: cap,
          note: sanitizeString(
            `${brokerLabel} isolated session allocation`,
            BLUEPRINT_LIMITS.MAX_NOTE_LEN,
            'Session capital allocation'
          ),
          createdAt: serverTimestamp(),
        });
        await batch.commit();
        return { id: sessRef.id, confirmedNetPnlInr: 0 };
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'sessions');
      }
    },
    [user, effectiveBroker]
  );

  // 10. Automatic Due-Date Runner for Scheduled Future Trading Sessions (Asia/Kolkata)
  useEffect(() => {
    if (!authReady || !user || !brokerConnected) return;

    const checkDueSchedules = async () => {
      if (!auth.currentUser) return;
      const now = Date.now();
      const dueList = scheduledInvestments.filter(
        (s) =>
          s.status === 'PENDING' &&
          s.scheduledForMs <= now &&
          !applyingScheduleRef.current.has(s.id)
      );

      for (const item of dueList) {
        applyingScheduleRef.current.add(item.id);
        try {
          // If schedule specifies a different broker and engine isn't running, attempt safe switch first
          if (item.broker && item.broker !== effectiveBroker && !autoPilot?.running) {
            const switched = await activateSavedBroker(item.broker);
            if (!switched) {
              applyingScheduleRef.current.delete(item.id);
              continue;
            }
          }

          if (activeSession && activeSession.status !== 'CLOSED' && autoPilot?.running) {
            // Top up active running session
            const resp = await authFetch('/api/autopilot/topup', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                extraAmountInr: item.extraAmountInr,
                profitTargetInr: item.profitTargetInr,
                executionMode: item.executionMode,
              }),
            });
            if (!resp.ok) {
              applyingScheduleRef.current.delete(item.id);
              continue;
            }
            const sessRef = doc(db, 'sessions', activeSession.id);
            const schedRef = doc(db, 'scheduledInvestments', item.id);
            const ledgerRef = doc(collection(db, 'capitalEntries'));
            const batch = writeBatch(db);
            batch.update(sessRef, {
              allocatedCapitalInr: round2(activeSession.allocatedCapitalInr + item.extraAmountInr),
              availableCashInr: round2(activeSession.availableCashInr + item.extraAmountInr),
              updatedAt: serverTimestamp(),
            });
            batch.set(ledgerRef, {
              userId: user.uid,
              sessionId: activeSession.id,
              entryType: 'ALLOCATION',
              pair: 'INR',
              grossAmountInr: round2(item.extraAmountInr),
              feeGstInr: 0,
              tdsInr: 0,
              netAmountInr: round2(item.extraAmountInr),
              note: sanitizeString(
                `Scheduled session applied (+₹${item.extraAmountInr.toLocaleString('en-IN')})`,
                BLUEPRINT_LIMITS.MAX_NOTE_LEN,
                'Scheduled session applied'
              ),
              createdAt: serverTimestamp(),
            });
            batch.update(schedRef, {
              status: 'APPLIED',
              note: sanitizeString(
                `Pre-flight passed & applied on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`,
                120,
                'Applied automatically'
              ),
              updatedAt: serverTimestamp(),
            });
            await batch.commit();
          } else {
            // Auto-start scheduled trading session after pre-flight safety/balance check
            const targetPnl =
              item.profitTargetInr && item.profitTargetInr > 0
                ? item.profitTargetInr
                : round2(Math.max(10, item.extraAmountInr * 0.05));
            const sessionInfo = await ensureOrUpdateSession(item.extraAmountInr, targetPnl, true);
            const startResp = await authFetch('/api/autopilot/start', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId: sessionInfo.id,
                investmentInr: item.extraAmountInr,
                profitTargetInr: targetPnl,
                confirmedNetPnlInr: 0,
                executionMode: item.executionMode,
                extraProfitMode,
              }),
            });
            if (!startResp.ok) {
              applyingScheduleRef.current.delete(item.id);
              continue;
            }
            await updateDoc(doc(db, 'scheduledInvestments', item.id), {
              status: 'APPLIED',
              note: sanitizeString(
                `Auto-started session on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`,
                120,
                'Auto-started session'
              ),
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          applyingScheduleRef.current.delete(item.id);
        }
      }
    };

    void checkDueSchedules();
    const timer = window.setInterval(() => void checkDueSchedules(), 15_000);
    return () => window.clearInterval(timer);
  }, [
    authReady,
    user,
    authFetch,
    brokerConnected,
    activeSession,
    scheduledInvestments,
    autoPilot?.running,
    effectiveBroker,
    activateSavedBroker,
    ensureOrUpdateSession,
    extraProfitMode,
  ]);

  const toggleExtraProfitMode = useCallback(
    async (enabled: boolean) => {
      setExtraProfitMode(enabled);
      if (!auth.currentUser) return;
      try {
        await authFetch('/api/autopilot/extra-profit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled }),
        });
      } catch {
        // ignore
      }
    },
    [authFetch]
  );

  const startAutonomousTrading = useCallback(
    async (investmentInr: number, profitTargetInr: number, mode?: ExecutionMode) => {
      if (!auth.currentUser) return;
      if (investmentInr <= 0 || profitTargetInr <= 0) {
        setActionError('Enter an Investment Amount and Desired Profit greater than ₹0.');
        return;
      }
      const chosenMode = mode || executionMode;
      if (mode) setExecutionMode(mode);

      setStartingOrStopping(true);
      setActionError(null);
      try {
        // Always start a brand-new isolated session starting cleanly at ₹0 realized P&L and 0 active trades
        const sessionInfo = await ensureOrUpdateSession(investmentInr, profitTargetInr, true);
        const resp = await authFetch('/api/autopilot/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionInfo.id,
            investmentInr,
            profitTargetInr,
            confirmedNetPnlInr: 0,
            executionMode: chosenMode,
            extraProfitMode,
          }),
        });
        const data = (await resp.json()) as { error?: string; inrWalletBalance?: number };
        if (!resp.ok) {
          try {
            const sSnap = await getDoc(doc(db, 'sessions', sessionInfo.id));
            if (sSnap.exists()) {
              const d = sSnap.data();
              await updateDoc(doc(db, 'sessions', sessionInfo.id), {
                name: d.name,
                allocatedCapitalInr: d.allocatedCapitalInr,
                availableCashInr: d.availableCashInr,
                netProfitTargetInr: d.netProfitTargetInr,
                mode: d.mode,
                status: 'PAUSED',
                updatedAt: serverTimestamp(),
              });
            }
          } catch {
            // Do not mask backend start error with rollback failure
          }
          throw new Error(data.error || 'Unable to start autonomous trading.');
        }
        setBrokerConnected(true);
        if (typeof data.inrWalletBalance === 'number') {
          setInrWalletBalance(data.inrWalletBalance);
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to start autonomous trading.');
      } finally {
        setStartingOrStopping(false);
      }
    },
    [authFetch, ensureOrUpdateSession, executionMode, extraProfitMode]
  );

  const startFreshTargetCycle = useCallback(
    async (investmentInr: number, profitTargetInr: number, mode?: ExecutionMode) => {
      if (!auth.currentUser) return;
      if (investmentInr <= 0 || profitTargetInr <= 0) {
        setActionError('Enter an Investment Amount and Desired Profit greater than ₹0.');
        return;
      }
      const chosenMode = mode || executionMode;
      if (mode) setExecutionMode(mode);

      setStartingOrStopping(true);
      setActionError(null);
      try {
        const sessionInfo = await ensureOrUpdateSession(investmentInr, profitTargetInr, true);
        const resp = await authFetch('/api/autopilot/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionInfo.id,
            investmentInr,
            profitTargetInr,
            confirmedNetPnlInr: 0,
            executionMode: chosenMode,
            extraProfitMode,
          }),
        });
        const data = (await resp.json()) as { error?: string };
        if (!resp.ok) {
          throw new Error(data.error || 'Unable to start new trading cycle.');
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to start new cycle.');
      } finally {
        setStartingOrStopping(false);
      }
    },
    [authFetch, ensureOrUpdateSession, executionMode, extraProfitMode]
  );

  // Stop Trading stops NEW entries only (default sellOpenPosition = false)
  const stopAutonomousTrading = useCallback(
    async (sellOpenPosition = false) => {
      if (!auth.currentUser) return;
      setStartingOrStopping(true);
      setActionError(null);
      try {
        const resp = await authFetch('/api/autopilot/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sellOpenPosition }),
        });
        const data = (await resp.json()) as {
          error?: string;
          pendingEvents?: PendingLedgerSyncEvent[];
        };
        if (!resp.ok) {
          throw new Error(data.error || 'Failed to stop autonomous trading.');
        }
        if (Array.isArray(data.pendingEvents) && data.pendingEvents.length > 0) {
          await persistPendingEvents(data.pendingEvents);
        }
        if (activeSession && activeSession.status === 'ACTIVE') {
          await updateDoc(doc(db, 'sessions', activeSession.id), {
            name: activeSession.name,
            allocatedCapitalInr: activeSession.allocatedCapitalInr,
            availableCashInr: activeSession.availableCashInr,
            netProfitTargetInr: activeSession.netProfitTargetInr,
            mode: activeSession.mode,
            status: 'PAUSED',
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to stop autonomous trading.');
      } finally {
        setStartingOrStopping(false);
      }
    },
    [activeSession, authFetch, persistPendingEvents]
  );

  // Confirmed Close All Positions (separate explicit button)
  const closeAllPositions = useCallback(async () => {
    if (!auth.currentUser) return;
    setStartingOrStopping(true);
    setActionError(null);
    try {
      const resp = await authFetch('/api/autopilot/close-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      const data = (await resp.json()) as {
        error?: string;
        pendingEvents?: PendingLedgerSyncEvent[];
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to close open positions.');
      }
      if (Array.isArray(data.pendingEvents) && data.pendingEvents.length > 0) {
        await persistPendingEvents(data.pendingEvents);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to close open positions.');
    } finally {
      setStartingOrStopping(false);
    }
  }, [authFetch, persistPendingEvents]);

  // Confirmed Emergency Stop (Kill Switch + Halt + Close All)
  const emergencyStopTrading = useCallback(async () => {
    if (!auth.currentUser || !user) return;
    setStartingOrStopping(true);
    setActionError(null);
    try {
      const resp = await authFetch('/api/autopilot/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      const data = (await resp.json()) as {
        error?: string;
        pendingEvents?: PendingLedgerSyncEvent[];
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Emergency Stop failed.');
      }
      if (Array.isArray(data.pendingEvents) && data.pendingEvents.length > 0) {
        await persistPendingEvents(data.pendingEvents);
      }
      await updateDoc(doc(db, 'riskConfigs', user.uid), {
        killSwitchActive: true,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Emergency Stop failed.');
    } finally {
      setStartingOrStopping(false);
    }
  }, [authFetch, persistPendingEvents, user]);

  // 11. Future Trading Schedule (Create, Edit, Cancel — no artificial ₹500 floor!)
  const scheduleFutureInvestment = useCallback(
    async (params: {
      extraAmountInr: number;
      profitTargetInr?: number;
      broker?: BrokerProvider;
      scheduledForMs: number;
      scheduledDateLabel: string;
      executionMode: ExecutionMode;
      note?: string;
    }) => {
      if (!user) return;
      const amt = round2(Number(params.extraAmountInr) || 0);
      if (amt <= 0) {
        setActionError('Scheduled investment amount must be greater than ₹0.');
        return;
      }
      if (!params.scheduledForMs || params.scheduledForMs <= Date.now() + 30_000) {
        setActionError('Please choose a future date and time at least 1 minute ahead.');
        return;
      }

      setSchedulingInvestment(true);
      setActionError(null);
      try {
        const schedRef = doc(collection(db, 'scheduledInvestments'));
        const docPayload: Record<string, unknown> = {
          userId: user.uid,
          extraAmountInr: Math.min(1_000_000_000, amt),
          scheduledForMs: Math.min(4102444800000, Math.floor(params.scheduledForMs)),
          scheduledDateLabel: sanitizeString(params.scheduledDateLabel, 40, 'Scheduled Date'),
          executionMode: params.executionMode,
          status: 'PENDING',
          note: sanitizeString(
            params.note || `Scheduled session ₹${amt.toLocaleString('en-IN')}`,
            120,
            'Scheduled future session'
          ),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (params.profitTargetInr && params.profitTargetInr > 0) {
          docPayload.profitTargetInr = round2(Math.min(1_000_000_000, params.profitTargetInr));
        }
        if (params.broker) {
          docPayload.broker = params.broker;
        }
        await setDoc(schedRef, docPayload);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'scheduledInvestments');
      } finally {
        setSchedulingInvestment(false);
      }
    },
    [user]
  );

  const editScheduledInvestment = useCallback(
    async (
      scheduleId: string,
      params: {
        extraAmountInr: number;
        profitTargetInr?: number;
        broker?: BrokerProvider;
        scheduledForMs: number;
        scheduledDateLabel: string;
        executionMode: ExecutionMode;
        note?: string;
      }
    ) => {
      if (!user) return;
      const amt = round2(Number(params.extraAmountInr) || 0);
      if (amt <= 0) {
        setActionError('Scheduled investment amount must be greater than ₹0.');
        return;
      }
      setSchedulingInvestment(true);
      setActionError(null);
      try {
        const updatePayload: Record<string, unknown> = {
          extraAmountInr: Math.min(1_000_000_000, amt),
          scheduledForMs: Math.min(4102444800000, Math.floor(params.scheduledForMs)),
          scheduledDateLabel: sanitizeString(params.scheduledDateLabel, 40, 'Scheduled Date'),
          executionMode: params.executionMode,
          note: sanitizeString(
            params.note || `Updated schedule ₹${amt.toLocaleString('en-IN')}`,
            120,
            'Updated scheduled session'
          ),
          updatedAt: serverTimestamp(),
        };
        if (params.profitTargetInr && params.profitTargetInr > 0) {
          updatePayload.profitTargetInr = round2(Math.min(1_000_000_000, params.profitTargetInr));
        }
        if (params.broker) {
          updatePayload.broker = params.broker;
        }
        await updateDoc(doc(db, 'scheduledInvestments', scheduleId), updatePayload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `scheduledInvestments/${scheduleId}`);
      } finally {
        setSchedulingInvestment(false);
      }
    },
    [user]
  );

  const cancelScheduledInvestment = useCallback(
    async (scheduleId: string) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'scheduledInvestments', scheduleId), {
          status: 'CANCELLED',
          note: 'Cancelled by account owner before execution time',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `scheduledInvestments/${scheduleId}`);
      }
    },
    [user]
  );

  // 12. Kill Switch Toggle
  const toggleKillSwitch = useCallback(
    async (active: boolean) => {
      if (!user) return;
      setUpdatingKillSwitch(true);
      try {
        await updateDoc(doc(db, 'riskConfigs', user.uid), {
          killSwitchActive: active,
          updatedAt: serverTimestamp(),
        });
        if (active && auth.currentUser) {
          await authFetch('/api/autopilot/stop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sellOpenPosition: false }),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `riskConfigs/${user.uid}`);
      } finally {
        setUpdatingKillSwitch(false);
      }
    },
    [authFetch, user]
  );

  // 13. Isolated Paper Trading Actions
  const togglePaperTrading = useCallback(
    async (enabled: boolean, virtualCapitalInr?: number) => {
      if (!auth.currentUser) return;
      setUpdatingPaper(true);
      try {
        const resp = await authFetch('/api/paper/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled, virtualCapitalInr }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { paperTrading?: PaperTradingState };
          if (data.paperTrading) {
            setAutoPilot((prev) => (prev ? { ...prev, paperTrading: data.paperTrading! } : prev));
          }
        }
      } finally {
        setUpdatingPaper(false);
      }
    },
    [authFetch]
  );

  const resetPaperTrading = useCallback(
    async (virtualCapitalInr?: number) => {
      if (!auth.currentUser) return;
      setUpdatingPaper(true);
      try {
        const resp = await authFetch('/api/paper/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ virtualCapitalInr }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { paperTrading?: PaperTradingState };
          if (data.paperTrading) {
            setAutoPilot((prev) => (prev ? { ...prev, paperTrading: data.paperTrading! } : prev));
          }
        }
      } finally {
        setUpdatingPaper(false);
      }
    },
    [authFetch]
  );

  // 14. Research & Market Intelligence
  const refreshMarketIntelligence = useCallback(
    async (force = false) => {
      if (!auth.currentUser) return;
      setLoadingIntelligence(true);
      try {
        const resp = await authFetch(
          `/api/research/intelligence?broker=${effectiveBroker}${force ? '&refresh=1' : ''}`
        );
        if (resp.ok) {
          const data = (await resp.json()) as MarketIntelligencePayload;
          setMarketIntelligence(data);
        }
      } catch {
        // ignore
      } finally {
        setLoadingIntelligence(false);
      }
    },
    [authFetch, effectiveBroker]
  );

  // 15. System Health & Reconciliation
  const refreshSystemHealth = useCallback(
    async (forceProbe = false) => {
      if (!auth.currentUser) return;
      setLoadingHealth(true);
      try {
        const resp = await authFetch(
          forceProbe ? '/api/system/health?probe=1' : '/api/system/health'
        );
        if (resp.ok) {
          const data = (await resp.json()) as SystemHealthPayload;
          setSystemHealth(data);
        }
      } catch {
        // ignore
      } finally {
        setLoadingHealth(false);
      }
    },
    [authFetch]
  );

  const runReconciliation = useCallback(async () => {
    if (!auth.currentUser) return;
    setReconciling(true);
    try {
      const resp = await authFetch('/api/system/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (resp.ok) {
        await refreshSystemHealth();
      }
    } finally {
      setReconciling(false);
    }
  }, [authFetch, refreshSystemHealth]);

  // 16. AI Chat Assistant
  const sendChatMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !auth.currentUser) return;
      const userMsg: AssistantChatMessage = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: trimmed,
        timestamp: Date.now(),
      };
      setChatMessages((prev) => [...prev, userMsg]);
      setSendingChat(true);
      try {
        const resp = await authFetch('/api/assistant/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: trimmed,
            history: chatMessages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
            clientSummary: {
              todayNetProfitInr,
              totalLifetimeNetProfitInr,
              totalClosedTradesCount,
              overallWinRatePct,
              activeSessionName: activeSession?.name || null,
              pendingScheduledSessions: scheduledInvestments.filter((s) => s.status === 'PENDING').length,
            },
          }),
        });
        const data = (await resp.json()) as { reply?: string; error?: string };
        setChatMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content:
              resp.ok && data.reply
                ? data.reply
                : data.error || 'Unable to process your question right now.',
            timestamp: Date.now(),
          },
        ]);
      } catch (err) {
        setChatMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            content: err instanceof Error ? err.message : 'Network error reaching LaxmiAI Assistant.',
            timestamp: Date.now(),
          },
        ]);
      } finally {
        setSendingChat(false);
      }
    },
    [
      authFetch,
      chatMessages,
      todayNetProfitInr,
      totalLifetimeNetProfitInr,
      totalClosedTradesCount,
      overallWinRatePct,
      activeSession?.name,
      scheduledInvestments,
    ]
  );

  const clearChatHistory = useCallback(() => {
    setChatMessages([
      {
        id: `welcome_${Date.now()}`,
        role: 'assistant',
        content:
          'Chat cleared. Ask anything in Hindi, Hinglish, or English about your real balance, trades, profit target, or AI strategy decisions.',
        timestamp: Date.now(),
      },
    ]);
  }, []);

  const runPatternTrainingNow = useCallback(async () => {
    if (!auth.currentUser) return;
    setTrainingPatterns(true);
    try {
      const resp = await authFetch('/api/learning/train', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          patternMemory?: PatternMemorySummary;
          pendingLearnedPatterns?: LearnedPatternRecord[];
          pendingTradeReflections?: TradeReflectionRule[];
        };
        if (data.patternMemory) {
          setAutoPilot((prev) => (prev ? { ...prev, patternMemory: data.patternMemory } : prev));
        }
        if (
          (Array.isArray(data.pendingLearnedPatterns) && data.pendingLearnedPatterns.length > 0) ||
          (Array.isArray(data.pendingTradeReflections) && data.pendingTradeReflections.length > 0)
        ) {
          await persistPendingLearningData(
            [],
            data.pendingLearnedPatterns ?? [],
            data.pendingTradeReflections ?? []
          );
        }
      }
    } catch {
      // keep UI resilient
    } finally {
      setTrainingPatterns(false);
    }
  }, [authFetch, persistPendingLearningData]);

  const refreshStrategyPlaybook = useCallback(async () => {
    if (!auth.currentUser) return;
    setRefreshingPlaybook(true);
    setPlaybookRefreshMessage(null);
    try {
      const cutoff24hMs = Date.now() - 24 * 60 * 60 * 1000;
      const recentWinningTrades: Array<{
        id?: string;
        pair: string;
        direction: 'LONG' | 'SHORT';
        strategy: string;
        netPnlInr: number;
        closedAtMs: number;
        rsiAtEntry?: number;
        volumeRatioAtEntry?: number;
        maxDrawdownPct?: number;
      }> = [];

      // Collect closed profitable trades from Firestore positions (last 24 hours)
      for (const pos of positionsRef.current) {
        if (pos.status !== 'CLOSED' || !(pos.netRealizedPnlInr > 0)) continue;
        const closedAtMs =
          pos.updatedAt?.toMillis?.() ?? pos.createdAt?.toMillis?.() ?? 0;
        if (closedAtMs < cutoff24hMs) continue;
        recentWinningTrades.push({
          id: pos.id,
          pair: pos.pair,
          direction: pos.direction === 'SHORT' ? 'SHORT' : 'LONG',
          strategy: pos.strategyTag || 'LaxmiAI Adaptive Quant',
          netPnlInr: pos.netRealizedPnlInr,
          closedAtMs,
        });
      }

      // Also include last-24h winning learning snapshots (carries entry RSI, volume ratio & drawdown)
      for (const snap of learningSnapshotsRef.current) {
        if (
          (snap.outcomeKind === 'COMPLETED_TRADE' || snap.outcomeKind === 'PAPER_TRADE') &&
          snap.netPnlInr > 0 &&
          snap.recordedAtMs >= cutoff24hMs
        ) {
          recentWinningTrades.push({
            id: snap.id,
            pair: snap.pair,
            direction: /\[SHORT\]/i.test(snap.strategyUsed || '') ? 'SHORT' : 'LONG',
            strategy: snap.strategyUsed || 'LaxmiAI Adaptive Quant',
            netPnlInr: snap.netPnlInr,
            closedAtMs: snap.recordedAtMs,
            rsiAtEntry: snap.rsi14,
            volumeRatioAtEntry: snap.volumeRatio,
            maxDrawdownPct: snap.maxDrawdownPct,
          });
        }
      }

      const resp = await authFetch('/api/playbook/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recentWinningTrades }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        strategyPlaybook?: LocalStrategyPlaybook;
        stats?: {
          last24hWinCount: number;
          last24hAvgWinInr: number;
          clearedVerdictCacheEntries: number;
        };
        error?: string;
      };
      if (!resp.ok || !data.strategyPlaybook) {
        setPlaybookRefreshMessage(
          data.error || 'Unable to rebuild Local Strategy Playbook right now.'
        );
        return;
      }

      setAutoPilot((prev) =>
        prev ? { ...prev, strategyPlaybook: data.strategyPlaybook } : prev
      );
      const winCount = data.stats?.last24hWinCount ?? data.strategyPlaybook.last24hWinCount ?? 0;
      const avgWin = data.stats?.last24hAvgWinInr ?? data.strategyPlaybook.last24hAvgWinInr ?? 0;
      setPlaybookRefreshMessage(
        winCount > 0
          ? `Cleared cache & rebuilt Playbook v${data.strategyPlaybook.version} from ${winCount} successful trade${winCount === 1 ? '' : 's'} in the last 24h (Avg +₹${avgWin.toFixed(2)}).`
          : `Cleared cache & rebuilt clean baseline Playbook v${data.strategyPlaybook.version} (0 winning trades recorded in the last 24h).`
      );
      void refreshSystemHealth(false);
    } catch (err) {
      setPlaybookRefreshMessage(
        err instanceof Error ? err.message : 'Failed to refresh Local Strategy Playbook.'
      );
    } finally {
      setRefreshingPlaybook(false);
    }
  }, [authFetch, refreshSystemHealth]);

  const effectivePatternMemory = useMemo<PatternMemorySummary | null>(() => {
    if (autoPilot?.patternMemory) {
      return autoPilot.patternMemory;
    }
    if (
      learningSnapshots.length === 0 &&
      learnedPatterns.length === 0 &&
      tradeReflections.length === 0
    ) {
      return null;
    }
    const promotedWinning = learnedPatterns.filter(
      (p) => p.category === 'WINNING' && p.promotedToLive
    );
    const promotedTraps = learnedPatterns.filter(
      (p) => p.category === 'LOSING_TRAP' && p.promotedToLive
    );
    const observing = learnedPatterns.filter((p) => !p.promotedToLive);
    return {
      minPromotionSamples: 10,
      totalSnapshotsLearned: learningSnapshots.length,
      completedLiveTradesCount: learningSnapshots.filter((s) => s.outcomeKind === 'COMPLETED_TRADE').length,
      paperTradesCount: learningSnapshots.filter((s) => s.outcomeKind === 'PAPER_TRADE').length,
      rejectedSetupsCount: learningSnapshots.filter((s) => s.outcomeKind === 'REJECTED_SETUP').length,
      promotedWinningCount: promotedWinning.length,
      promotedTrapCount: promotedTraps.length,
      observingPatternsCount: observing.length,
      lastTrainedAtMs: learnedPatterns[0]?.lastTrainedAtMs ?? null,
      lastTrainedProvider: learnedPatterns[0]?.aiProviderLabel ?? 'LaxmiAI Pattern Engine',
      lastTrainingNote:
        learningSnapshots.length > 0
          ? `Synced ${learningSnapshots.length} experience snapshots & ${tradeReflections.length} reflection rules from cloud memory.`
          : 'Collecting live, paper & skipped setup snapshots.',
      topWinningPatterns: promotedWinning,
      avoidedLosingTraps: promotedTraps,
      observingPatterns: observing,
      recentSnapshots: learningSnapshots.slice(0, 20),
      liveSignalMatches: [],
      activePenaltyRules: tradeReflections.filter((r) => r.ruleType === 'PENALTY'),
      activeRewardLessons: tradeReflections.filter((r) => r.ruleType === 'REWARD'),
      blockedByPenaltyCount: 0,
    };
  }, [autoPilot?.patternMemory, learningSnapshots, learnedPatterns, tradeReflections]);

  const signInWithGoogle = useCallback(async () => {
    if (signingInRef.current) return;
    signingInRef.current = true;
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      signingInRef.current = false;
      setSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
  }, []);

  return (
    <TradingWorkspaceContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        authError,
        signInWithGoogle,
        signOutUser,
        activePage,
        setActivePage,
        activeSection,
        setActiveSection,
        openModal,
        setOpenModal,
        selectedBroker,
        setSelectedBroker,
        savedBrokers: effectiveSavedBrokers,
        executionMode,
        setExecutionMode,
        extraProfitMode,
        toggleExtraProfitMode,
        outboundIp,
        outboundIpMeta,
        brokerConnected,
        envSecretsAvailable,
        inrWalletBalance,
        brokerMessage,
        connectingBroker,
        testingBroker,
        brokerTestResults,
        connectBroker,
        activateSavedBroker,
        deactivateBroker,
        testBrokerConnection,
        refreshBrokerData,
        disconnectBroker,
        tickers,
        loadingTickers,
        realTradeHistory,
        strategyRankings,
        loadingStrategies,
        refreshStrategies,
        riskConfig,
        updatingKillSwitch,
        toggleKillSwitch,
        sessions,
        activeSession,
        positions,
        recentPositions,
        capitalEntries,
        scheduledInvestments,
        autoPilot,
        totalLifetimeNetProfitInr,
        todayNetProfitInr,
        totalClosedTradesCount,
        overallWinRatePct,
        startingOrStopping,
        actionError,
        clearActionError,
        startAutonomousTrading,
        stopAutonomousTrading,
        closeAllPositions,
        emergencyStopTrading,
        startFreshTargetCycle,
        schedulingInvestment,
        scheduleFutureInvestment,
        editScheduledInvestment,
        cancelScheduledInvestment,
        paperTrading: autoPilot?.paperTrading ?? null,
        updatingPaper,
        togglePaperTrading,
        resetPaperTrading,
        marketIntelligence,
        loadingIntelligence,
        refreshMarketIntelligence,
        systemHealth,
        loadingHealth,
        reconciling,
        refreshSystemHealth,
        runReconciliation,
        chatMessages,
        sendingChat,
        sendChatMessage,
        clearChatHistory,
        patternMemory: effectivePatternMemory,
        learningSnapshots,
        learnedPatterns,
        tradeReflections,
        trainingPatterns,
        runPatternTrainingNow,
        refreshingPlaybook,
        playbookRefreshMessage,
        refreshStrategyPlaybook,
      }}
    >
      {children}
    </TradingWorkspaceContext.Provider>
  );
}

export function useTradingWorkspace(): TradingWorkspaceContextValue {
  const ctx = useContext(TradingWorkspaceContext);
  if (!ctx) {
    throw new Error('useTradingWorkspace must be used inside TradingWorkspaceProvider');
  }
  return ctx;
}
