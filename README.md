# telstra-hackathon

A group hiking safety app, built for Telstra IoT Fest 2026.

A group of hikers shares one trip. Each phone checks in every few minutes with its position,
battery and radio signal. When a hiker cannot be reached, the app reminds them, then alerts the
rest of the group, then gives the trip leader the hiker's emergency contact. A coverage map shows
where Telstra's network is predicted to drop out, before the group walks into it.

## For the Telstra team

### How it uses Telstra's network

| Source | What the app does with it | State today |
|---|---|---|
| IoT Network Availability API | The backend asks for outages and planned work by suburb. The map shades a suburb with an outage or maintenance affecting 4G now. | Built end to end against the production gateway, with client credentials and the scope `iot-naap-network-availability:read`. The server needs `TELSTRA_CLIENT_ID` and `TELSTRA_CLIENT_SECRET`; without them the map says it couldn't check. |
| IoT Loss Of Connectivity API | A report that a phone dropped off the network marks the hiker `lost_connection` and starts the alerts at once, without waiting for a missed check-in. | The receiving side is built: `POST /api/webhooks/telstra_loss_of_connectivity`. Subscribing members' numbers with Telstra and reading Telstra's own callback format are not built, so in a demo the report is sent by hand (`backend/app/loss_of_connectivity.py`). |
| Location Retrieval API (beta, sandbox) | `GET /api/location/<phone>` passes one lookup through to the sandbox. | A pass-through only. The app does not use it: a hiker's position comes from the phone's GPS at each check-in. It needs `TELSTRA_LOCATION_TOKEN`, and a sandbox token lasts about an hour. |
| Telstra's modelled coverage, published by the ACCC | The Maps tab shades predicted 4G dead zones and turns a planned route red where no coverage is predicted. | Bundled in the app for Melbourne to Lerderderg Gorge, as at 31 January 2026. It is a prediction, not a measurement. |
| The phone's own radio reading (RSRP, RSRQ, service state) | Each check-in carries it, and the server turns it into a signal tier for each member. | Android only, through a small native module (`mobile/modules/telephony`). |

### What works today

- Accounts with a phone number and password, groups joined with a 6-character code, and trips
  the leader starts and ends.
- Check-ins from Android that keep going with the app closed or the screen off. A phone with no
  connection queues them and sends them later.
- A status for each member: `ok`, or `warning` with the issues `lost_connection`,
  `missed_check_in`, `low_battery` and `weak_signal`.
- Push alerts in three steps when a hiker cannot be reached: a reminder to the hiker at once, an
  alert to the rest of the group after 2 minutes, and the hiker's details and emergency contact to
  the trip leader after 30 minutes. A push that fails is retried for up to 6 hours.
- The coverage map: predicted dead zones, route colouring, and outages and planned work by suburb.

### What is simulated, and what is not built

- Loss-of-connectivity reports are sent by hand, as described above.
- **Demo walk** on the map replays a made-up hiker and made-up maintenance, labelled SIMULATED.
- Coverage is modelled, and covers one demo area.
- The Telstra webhook has no login or signature check, so anyone who knows a group ID and a
  member's phone number can call it.
- The backend sends no SMS. Phone numbers are not verified, and the emergency contact is shown to
  the trip leader, not contacted.
- Background check-ins and radio readings are native Android code. There is no iOS version of
  either.

### Try it

- **The API** is hosted at `https://hackathon.justinhadinata.com`. Check it with
  [`/api/health`](https://hackathon.justinhadinata.com/api/health) and read every route at
  [`/api/swagger`](https://hackathon.justinhadinata.com/api/swagger).
- **The app** is built from source: see [Mobile](#mobile-expo). Register two accounts, create a
  group with one, join it with the other and start the trip.
- **The map** works without a trip: open the Maps tab and press **Demo walk**.
- **A lost connection**, with the backend running on your computer:
  `python -m app.loss_of_connectivity <group id> +61412345678` (from `backend/`).

### How it fits together

```
Android app (Expo)  -- HTTPS -->  Flask API + SQLite  -- Expo push service -->  the group's phones
  bundled coverage                  |
  and suburb data                   |-->  Telstra IoT Network Availability API
                                    |<--  loss-of-connectivity webhook
```

The server runs in Docker on one VPS, behind Caddy for HTTPS. All data is in one SQLite file.
Passwords and login tokens are stored only as hashes.

### Team

Andrew Adisaputra, Andrew Matthew Swasti, Justin Hadinata, Kevin Jonathan and Marcell J Sugianto.

## Repository layout

```
.
├── mobile/    # React Native app (Expo, JavaScript)
├── backend/   # Flask API
├── data/      # Modelled Telstra coverage for the demo area (see data/README.md)
└── scripts/   # VPS setup and the coverage data build (scripts/coverage/)
```

## Mobile (Expo)

Requires Node 22.13 or newer.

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

Background check-ins and radio readings are native Android code, which Expo Go does not include.
To run the app with them, build it yourself (needs the Android SDK and a device or emulator):

```bash
cd mobile
npx expo run:android
```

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

> The API is served over HTTPS at `hackathon.justinhadinata.com`; Caddy gets and renews the
> certificate. Plain HTTP on the IP address stays open for older app builds, which is why
> release builds still allow cleartext traffic (`expo-build-properties` in `app.json`).
