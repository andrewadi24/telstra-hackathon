# telstra-hackathon

Group hiking safety app for Telstra IoT Fest 2026.

```
.
├── mobile/    # React Native app (Expo, JavaScript)
└── backend/   # Flask API
```

## Mobile (Expo)

Requires Node 20+.

```bash
cd mobile
npm install
npm start          # then scan the QR code with Expo Go, or press a / i
```

The API URL comes from `EXPO_PUBLIC_API_URL`. For local dev on a phone, create
`mobile/.env` with your computer's LAN IP, e.g.
`EXPO_PUBLIC_API_URL=http://192.168.1.20:5000`. Production builds use the VPS
(set in `mobile/eas.json`).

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

## Releasing

Releases are triggered by pushing a git tag.

| What | Command | Result |
|------|---------|--------|
| Deploy backend to VPS | `git tag backend-v0.1.0 && git push origin backend-v0.1.0` | Tests run, code is synced to `31.220.63.39`, gunicorn restarts, health check at `http://31.220.63.39/api/health` |
| Production app build | `git tag mobile-v0.1.0 && git push origin mobile-v0.1.0` | EAS production build (Android `.aab`) starts on expo.dev |

Bump the version number each time (tags must be unique). The mobile build can
also be started manually from the Actions tab, with a choice of android / ios / all.

### One-time setup

**Backend / VPS**

1. On the VPS, run the setup script once as a sudo-capable user (installs
   Python, nginx, a systemd service and a passwordless restart rule):
   ```bash
   scp backend/deploy/setup-server.sh <user>@31.220.63.39:~
   ssh <user>@31.220.63.39 'bash setup-server.sh'
   ```
   Then put real secrets in `/opt/telstra-hackathon/backend/.env` on the server.
2. Create an SSH key just for deploys and authorise it on the VPS:
   ```bash
   ssh-keygen -t ed25519 -f deploy_key -N "" -C "github-actions"
   ssh-copy-id -i deploy_key.pub <user>@31.220.63.39
   ```
3. In GitHub → Settings → Secrets and variables → Actions, add:
   - `VPS_USER`: the VPS username
   - `VPS_SSH_KEY`: the contents of the private `deploy_key` file

**Mobile / EAS**

1. Link the app to your Expo account once (adds `projectId` to `app.json`;
   commit that change):
   ```bash
   cd mobile
   npx eas-cli@latest login
   npx eas-cli@latest init
   ```
2. Create an access token at expo.dev → Account settings → Access tokens, and
   add it as the GitHub secret `EXPO_TOKEN`.
3. iOS builds also need an Apple Developer account; run
   `npx eas-cli build -p ios --profile production` locally once to set up
   credentials.

> The backend is served over plain HTTP on the IP address, so release builds
> allow cleartext traffic (`expo-build-properties` in `app.json`). Once you
> have a domain with HTTPS, update `EXPO_PUBLIC_API_URL` in `eas.json` and
> remove that setting.
