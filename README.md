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

Start Flask using the backend instructions below. In Expo Go, the app calls
Flask directly on port `5000` of the computer serving Expo. Connect the phone
and computer to the same Wi-Fi, then scan Expo's QR code.

To use a different backend address, set `EXPO_PUBLIC_API_URL` in `mobile/.env`,
for example `EXPO_PUBLIC_API_URL=http://192.168.1.20:5000`.
Production builds use the VPS configured in `mobile/eas.json`.

## Backend (Flask)

The demo trip shares a five-minute heartbeat. With Expo Go in the foreground, each
member samples on the same server-clock boundaries and queues the sample if offline.
The Groups screen shows the current interval and next heartbeat, and refreshes member results as they arrive.
Flask allows 30 seconds for delivery before marking a scheduled heartbeat missed.
Andrew is the demo trip leader and the default Expo member (ID `4`). The app opens
the default group while it exists. At the top, tap **Edit interval** beside **Heartbeat**,
choose a preset or enter 1–1440 whole minutes, then tap **Save**. The back arrow
opens the **Groups** list. Tap the group name to return to its members.
The setting is stored with the trip. Other members see it on their next group refresh.
To try the seeded member view, run a separate Expo session with `EXPO_PUBLIC_MEMBER_ID=3`.
The demo API checks the supplied member ID when handling `PUT /api/group/heartbeat`,
for example `{"memberId":"4","intervalMinutes":2}`. The demo has no sign-in.

To create a group, open **Groups** using the back arrow or the bottom tab, then
tap **Create group** and enter your name and a group name. Share the eight-character
code shown in the group with the other hikers. They can tap **Join group**, enter
their name and the code, and open the group. The creator can tap **Start trip**
on its member screen. Members can join a trip after it starts. Each group has its
own heartbeat interval, members and alerts. Joined groups are saved on the phone.
The leader can select **Delete group** on its member screen and confirm to
permanently remove the group and its trip history for everyone.
The seeded default group has its own join code and supports the same leader
actions. Startup adopts existing demo trip data and respects any prior deletion.

The new API actions are `POST /api/groups` with `memberId`, `name`, `groupName`
and an optional unique `requestId`, `POST /api/groups/join` with `memberId`,
`name` and `joinCode`, and `POST /api/groups/<group_id>/start` with the leader's
`memberId`. `DELETE /api/groups/<group_id>` takes the leader's `memberId` in
the JSON body. `GET /api/groups?memberId=<id>` lists a member's groups. The app
generates and stores a demo member ID on the phone. Group-specific monitoring
requests include `X-Trip-Group-Id` and `X-Trip-Member-Id` headers. This prototype
does not authenticate member IDs or group codes.

To assess phone GPS against a real trip area, set `TRIP_AREA` in `backend/.env`
to `latitude,longitude,radius_in_metres` and restart Flask. A fresh fix whose
accuracy circle lies outside that area raises a possible-lost alert even while
the phone is connected. The demo also supports simulated Telstra location evidence.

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

Or run it exactly as production does, in Docker (Caddy on ports 80/443 → gunicorn):

```bash
cd backend
cp .env.example .env
docker compose up --build        # http://localhost/api/health
```

Both containers use `restart: unless-stopped`, so they restart automatically if
they crash and come back after the server reboots. The API container also has a
health check (`docker compose ps` shows `healthy`).

Handy commands on the VPS (`cd /opt/telstra-hackathon/backend`):

```bash
docker compose ps                # status + health
docker compose logs -f api       # live logs
docker compose restart api       # manual restart
```

## Releasing

Releases are triggered by pushing a git tag.

| What | Command | Result |
|------|---------|--------|
| Deploy backend to VPS | `git tag backend-v0.1.0 && git push origin backend-v0.1.0` | Tests run, code is synced to `31.220.63.39`, `docker compose up -d --build` rebuilds and restarts the containers, health check at `https://hackathon.justinhadinata.com/api/health` |
| Production app build | `git tag mobile-v0.1.0 && git push origin mobile-v0.1.0` | EAS production build (Android `.aab`) starts on expo.dev |

Bump the version number each time (tags must be unique). The mobile build can
also be started manually from the Actions tab, with a choice of android / ios / all.

### One-time setup

**Backend / VPS**

1. On the VPS, run the setup script once as a sudo-capable user (installs
   Docker, starts it on boot, adds you to the `docker` group, creates the app
   folder and a `.env`):
   ```bash
   scp backend/deploy/setup-server.sh <user>@31.220.63.39:~
   ssh <user>@31.220.63.39 'bash setup-server.sh'
   ```
   Log out and back in once so the `docker` group applies, then put real
   secrets in `/opt/telstra-hackathon/backend/.env` on the server.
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
