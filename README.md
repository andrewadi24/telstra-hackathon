# telstra-hackathon

Group hiking safety app for Telstra IoT Fest 2026.

```
.
├── mobile/    # React Native app (Expo, TypeScript)
└── backend/   # Flask API
```

## Mobile (Expo)

Requires Node 20+.

```bash
cd mobile
npm install
npm start          # then scan the QR code with Expo Go, or press a / i
```

## Backend (Flask)

Requires Python 3.11+.

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env             # add your API credentials
python run.py                    # http://localhost:5000/api/health
pytest                           # run tests
```

When testing on a physical phone, point the app at your computer's LAN IP
(e.g. `http://192.168.1.20:5000`), not `localhost`.
