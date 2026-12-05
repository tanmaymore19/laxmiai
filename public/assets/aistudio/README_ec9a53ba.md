# LaxmiAI – Personal Autonomous AI Crypto Trading System

## ⚠️ SECURITY NOTICE
**REVOKE** the NVIDIA API key shared in the initial setup prompt immediately at [build.nvidia.com](https://build.nvidia.com). Generate a new one and provision it exclusively through Google Cloud Secret Manager.

---

## Project Structure

```
LaxmiAI/
├── android_app/              # Flutter Android application
│   ├── lib/
│   │   ├── main.dart
│   │   ├── core/
│   │   │   ├── theme/app_theme.dart        # Premium dark gold design system
│   │   │   ├── constants/app_constants.dart
│   │   │   └── utils/format_utils.dart
│   │   ├── features/
│   │   │   ├── dashboard/                  # Home Dashboard ✅
│   │   │   ├── trade_setup/                # Investment & Target Manager ✅
│   │   │   ├── ai_center/                  # AI Command Center ✅
│   │   │   ├── active_trades/              # Active Positions ✅
│   │   │   ├── capital/                    # Capital Management ✅
│   │   │   ├── risk_center/                # Risk Center + Controls ✅
│   │   │   ├── analytics/                  # Phase 3
│   │   │   ├── reports/                    # Phase 3
│   │   │   ├── strategy_lab/               # Phase 4
│   │   │   └── settings/                   # Phase 3
│   │   └── shared/widgets/laxmi_widgets.dart
│   └── pubspec.yaml
│
├── backend/                  # Python FastAPI trading engine
│   ├── main.py               # FastAPI app
│   ├── requirements.txt
│   ├── Dockerfile
│   ├── app/
│   │   ├── core/
│   │   │   ├── config.py         # Settings from env vars
│   │   │   ├── secrets.py        # Secret Manager client ✅
│   │   │   ├── firebase_client.py
│   │   │   └── logging_config.py
│   │   ├── api/routes/
│   │   │   ├── health.py         # Health check ✅
│   │   │   ├── session.py        # Trading session API
│   │   │   ├── trading.py        # Order management API
│   │   │   └── risk.py           # Risk status API
│   │   ├── engine/
│   │   │   └── risk_engine.py    # Deterministic Risk Engine ✅ + Net P/L Calculator ✅
│   │   ├── integrations/
│   │   │   ├── coindcx_client.py # CoinDCX API client ✅
│   │   │   └── nvidia_client.py  # Nemotron Ultra client ✅
│   │   └── agents/               # Phase 4 — AI agent implementations
│   └── tests/
│       └── test_risk_engine.py   # Risk engine unit tests ✅
│
└── infrastructure/
    ├── firestore.rules           # Firestore security rules ✅
    └── cloudbuild.yaml           # Cloud Run CI/CD ✅
```

---

## Development Phases

| Phase | Status | Description |
|---|---|---|
| Phase 1 – Architecture | ✅ Complete | Architecture docs, DB schema, threat model |
| Phase 2 – Flutter UI | ✅ Core screens done | Dashboard, Trade Setup, AI Center, Positions, Risk Center, Capital |
| Phase 3 – Backend Core | 🔄 Stubs ready | Auth middleware, Session CRUD, FCM, full Firestore integration |
| Phase 4 – AI Engine | 📋 Planned | Agent orchestration, strategy discovery, backtesting |
| Phase 5 – CoinDCX | 📋 Planned | Full order lifecycle, reconciliation |
| Phase 6 – Testing | 📋 Planned | Paper trading, integration tests |
| Phase 7 – Production | 📋 Planned | Cloud Run deploy, monitoring |

---

## Setup Instructions

### Prerequisites
- Flutter SDK 3.3+
- Python 3.12+
- Firebase project with Firestore, Auth, FCM, App Check enabled
- Google Cloud project with Secret Manager, Cloud Run enabled
- CoinDCX account with API key (trade-only permissions, NO withdrawal)
- NVIDIA NIM account with valid API key (new key — revoke the old one)

### Flutter App Setup
```bash
cd android_app
flutter pub get
# Add google-services.json from Firebase console
flutter run
```

### Backend Setup
```bash
cd backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt

# Set required environment variables
export FIREBASE_PROJECT_ID=your-project-id
export GCP_PROJECT_ID=your-project-id
export OWNER_UID=your-firebase-uid

# Run tests
pytest tests/ -v

# Run locally (Secret Manager won't work without GCP credentials)
uvicorn main:app --reload --port 8080
```

### Secret Manager Setup (run once)
```bash
# Store secrets — NEVER hardcode these values
echo -n "YOUR_NVIDIA_API_KEY" | gcloud secrets create NVIDIA_API_KEY --data-file=-
echo -n "YOUR_COINDCX_API_KEY" | gcloud secrets create COINDCX_API_KEY --data-file=-
echo -n "YOUR_COINDCX_API_SECRET" | gcloud secrets create COINDCX_API_SECRET --data-file=-
echo -n "YOUR_OWNER_FIREBASE_UID" | gcloud secrets create OWNER_UID --data-file=-
```

### Cloud Run Deployment
```bash
cd infrastructure
gcloud builds submit --config cloudbuild.yaml --project YOUR_PROJECT_ID
```

---

## Key Design Decisions

| Decision | Choice | Reason |
|---|---|---|
| AI Model | NVIDIA Nemotron 3 Ultra | Confirmed available at integrate.api.nvidia.com/v1 |
| Cloud region | asia-south1 (Mumbai) | Closest to CoinDCX, lowest latency |
| Persistent backend | Cloud Run (min-instances=1) | ~₹1,250/month, managed, auto-restart |
| State storage | Cloud Firestore | Real-time Android sync, managed |
| Secret storage | Google Cloud Secret Manager | Only secure option; never env vars for secrets |
| Trading type | Spot only | Safety requirement; no leverage, margin, or futures |
| Target definition | Strict net P/L | After fees + GST + TDS + slippage |

---

## Important Financial Notes

- **TDS**: 1% deducted by CoinDCX on every sell transaction (Indian tax law)
- **GST**: 18% on trading fees (not on trade value)
- **Capital Gains Tax**: 30% flat on profits — this is YOUR reporting responsibility; not deducted by system
- **Target achievement**: Only confirmed, reconciled net P/L counts — never unrealized P/L
- **Withdrawal**: Manual only via CoinDCX app — this system will never implement withdrawals

---

*LaxmiAI v1.0 | Architecture v1.0 | Built for production, not demonstration*
