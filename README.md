# telstra-hackathon

Group hiking safety app for Telstra IoT Fest 2026.

```
.
├── mobile/    # React Native app (Expo, JavaScript)
├── backend/   # Flask API
├── data/      # Modelled Telstra coverage for the demo area (see data/README.md)
└── scripts/   # VPS setup and the coverage data build (scripts/coverage/)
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

### Coverage map

The Maps tab shows Telstra's **modelled** outdoor coverage as at 31 January 2026, from the ACCC
(CC BY 2.5 AU), for Melbourne to Lerderderg Gorge. It is a prediction, not a measurement.

| On the map | Meaning |
|---|---|
| Red shading | Dead zone: no predicted 4G (including spots with 5G only) |
| Plain map inside the dashed box | Predicted coverage |
| Grey outside the box | No data |

Corners of the shaded areas are rounded for drawing only, moving an edge by at most 40 m. Status
lookups and route colouring use the exact shapes.

Tap the map to read the status of a spot. A planned route turns red where no coverage is
predicted. **Demo walk** replays a simulated hiker walking into a dead zone and back. It is for
demonstrations: it does not change the phone's location, check in or tell the group anything.

#### Outages and planned work

The map also shows what Telstra's IoT Network Availability API reports for a suburb: an outage or
planned maintenance now, work in the next 24 hours, later work, or nothing reported. It checks the
suburb of the tapped spot (or your own) and the suburbs a planned route crosses, at most 12 of them.
It does not scan the whole map.

| On the map | Meaning |
|---|---|
| Orange shading | An outage or maintenance affecting 4G now, in a checked suburb |

- "No reported outages" says nothing about signal: a suburb can be clear and still be a dead zone.
- A check that fails shows "Couldn't check", never "no outages".
- 5G-only events are mentioned but not shaded, because the coverage layer is 4G.
- **Demo walk** shows made-up maintenance in the suburb where it starts, labelled SIMULATED.
- It only informs the map. It does not change anyone's status or alerts.

The app asks the backend, which holds the Telstra credentials: set `TELSTRA_CLIENT_ID` and
`TELSTRA_CLIENT_SECRET` in `backend/.env` (see `.env.example`) and restart it. The client needs the
scope `iot-naap-network-availability:read`. Without them the map says it couldn't check.

The layers and suburb boundaries are bundled in the app (`mobile/src/coverage/data/`), so coverage
lookups need no network, but the outage check and the background map do. To change the area or update the data, see
[data/README.md](data/README.md) and rebuild the app. The demo walk
(`mobile/src/coverage/demoWalk.js`) is a fixed path, so a new area needs a new path.

## Backend (Flask)

A group is one trip. People register with a phone number and password, create or
join a group with its code, and the leader starts the trip. While it is in
progress each phone checks in at least every few minutes (5 by default).

Each member is `ok` or has a `warning` with a list of issues:

| Issue | Rule | Push alert? |
|---|---|---|
| `lost_connection` | Telstra reported the phone off the network, and it has not checked in since | Yes |
| `missed_check_in` | The last check-in is older than the interval plus 30 seconds | Yes |
| `low_battery` | The last reported battery was 15% or less | No |
| `weak_signal` | The member's signal tier is `weak` or `none` (see below) | No |

After 30 minutes of unreachability, the trip leader's registered app devices receive a push with
the hiker's name, group, when the phone became unreachable (Melbourne time), and their saved
emergency contact.
If the leader is the one who cannot be reached, every other member's registered devices receive it
instead.
After a missed check-in clears, the group shows when the hiker reconnected.

A phone with no connection queues its check-ins and sends them later, so each one is dated by
when the phone took it, not by when it arrived. The phone sends `observedAt` and `sentAt`, both on
its own clock, so a wrong phone clock does not matter. A late check-in never replaces newer
readings. The position has its own fix time and accuracy.

A push alert that Expo cannot take (no connection, rate limit or server error) is sent again with
growing pauses, for up to 6 hours, and only while the problem it reports is still there. Waiting
pushes are kept in the database, so they survive a restart. Expo's receipts are checked 15
minutes after sending.

A server that was down could not receive check-ins. When it starts, a member whose check-in fell
due while it was down, or falls due in its first 2 minutes, has until the end of those 2 minutes
before counting as missed. Someone already overdue before the outage is still alerted at once.

Each check-in (the heartbeat) also carries the phone's `telephony` radio reading, `charging`
and `lowPowerMode`. A member's signal is `good`, `fair`, `weak`, `none` (shown as "No Signal") or
`unavailable` (the default when nothing usable has been reported). When the radio is in service,
the tier is a score from RSRP (how strong the tower is, 75%) and RSRQ (how clean it is, 25%):

```
score = 100 * (0.75 * power + 0.25 * quality)
power   = RSRP from 0 at -130 dBm to 1 at -80 dBm
quality = RSRQ from 0 at -20 dB  to 1 at -10 dB     (-12 dB if the phone gives none)
```

| Score | Tier | With a typical RSRQ, about |
|---|---|---|
| 70 or more | `good` | -97 dBm or stronger |
| 55 to 70 | `fair` | -107 to -97 dBm |
| 35 to 55 | `weak` | -120 to -107 dBm |
| below 35 | `none` | weaker than -120 dBm |

`power_off`, `out_of_service` and `emergency_only` are `none`. With no usable radio reading (no
reading, `unavailable`, `permission_denied` or no RSRP) the `signal` the phone worked out from its
network connection is used, and if there is none the tier is `unavailable`. The rules and
cut-offs are in `status.py` (`signal_tier`, `radio_score`).

Where things are in `backend/app/`:

| File | What it holds |
|---|---|
| `status.py` | The status rules above. The whole rule book. |
| `groups.py` | Group and trip routes, including check-in |
| `alerts.py` | The 15-second timer that decides which push alerts are due |
| `authentication.py` | Register, login, logout, profile |
| `push.py` | Push-token routes, and delivery through Expo with retries and receipts |
| `telstra.py` | The Telstra loss-of-connectivity webhook |
| `db.py` | The SQLite tables |

Every route except health, register, login and the Telstra webhook needs
`Authorization: Bearer <token>`. Full reference: `/api/swagger` on any running server.
Phone numbers are not verified by SMS, and the backend sends no SMS.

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
