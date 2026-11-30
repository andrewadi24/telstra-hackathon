# Group hiking safety app

**Telstra IoT Fest 2026** · Android app (React Native) + Flask API

When someone in a hiking group goes quiet, the rest of the group often finds out too late. This app
makes silence visible. Each hiker's phone checks in automatically during a trip, with its battery,
signal and last position. If a check-in is missed, the app reminds that hiker, then alerts the group,
then escalates to the trip leader with the hiker's emergency contact. Before and during the walk, a
map shows where Telstra's coverage model predicts no 4G, and any outages Telstra reports nearby.

Safety decisions come from [plain, testable rules](backend/app/status.py). No AI or machine learning
is involved.

---

## For markers: where to start

| I want to... | You need | Go to |
|---|---|---|
| **Use the app** (quickest) | An Android phone | [Install the APK](#1-install-the-app) |
| **See alerts happen** with one phone | The APK and a web browser | [Demo walkthrough](#demo-walkthrough-one-phone-about-10-minutes) |
| **Explore the API** | A web browser only | [Live API docs](https://hackathon.justinhadinata.com/api/swagger/) |
| **Run it from source** | A computer with Android Studio | [Run from source](#run-from-source) |

The backend is already live, so nothing needs to be set up to try the app.

### Best environment

| | Recommended | Why |
|---|---|---|
| **Phone** | A real Android phone with a SIM, Android 10 or newer | Only a real phone gives real signal readings. Older than Android 10 reports no radio strength. |
| **Number of phones** | Two (one is enough with the walkthrough below) | You can see one hiker's silence alert another |
| **Network** | Internet on the phone, notifications allowed | Check-ins, alerts and the map background need it |
| **Computer** (source only) | macOS | The project is developed and built on macOS. The backend tests also run on Linux. Windows is untested. |

iPhone is not supported: background check-ins, signal readings and push alerts are Android only.
**Expo Go will not work**, because the app contains its own native Android code.

---

## 1. Install the app

1. On the Android phone, open
   **[the APK download](https://expo.dev/artifacts/eas/KVesTUCTUTXtB2D12M04YJqQeZzPT1rEVjGyOV0IWCY.apk)**
   (about 72 MB, Android 7 or newer, available until **14 December 2026**). After that,
   [build it from source](#run-from-source).
2. Open the file. If Android asks, allow your browser to install unknown apps.
3. Register with a name, an Australian mobile number such as `0412 345 678` (or an international
   number starting with `+`), and a password of at least 6 characters. No SMS is sent, so a made-up
   number works. Do not reuse a real password.

The APK talks to the live server at `https://hackathon.justinhadinata.com`.

## Demo walkthrough (one phone, about 10 minutes)

Your phone is the trip leader. A second "hiker", created in the browser, goes quiet so you can watch
what happens.

**Set up the group**

1. In the app, open **Groups** → **Create group**. Allow the permissions it asks for, and turn on
   everything on the setup screen (including location "Allow all the time"). Note the **group code**.
2. In a browser, open the [live API docs](https://hackathon.justinhadinata.com/api/swagger/).
   Under `POST /auth/register`, choose **Try it out** and send a second person:
   ```json
   {
     "name": "Sam",
     "phone": "0400 123 987",
     "password": "demo123",
     "emergencyContactName": "Alex",
     "emergencyContactPhone": "0400 123 988"
   }
   ```
   If the number is already registered, change a few digits.
3. Copy the `token` from the reply, press **Authorize** at the top of the page and paste it.
4. Under `POST /groups/join`, send `{"joinCode": "YOUR_CODE"}`. Copy the `id` in the reply: that is
   the group ID.

**Watch the alerts**

5. In the app, open the group → settings (gear) → **Edit interval** → **1 min** → **Save**.
6. Go back and press **Start trip**.

| Time after start | What you should see |
|---|---|
| About 1½ minutes | Sam shows as **Unreachable** under **Need help** |
| About 3½ minutes | Your phone receives **"Sam can't be reached"** |
| 30 minutes (optional) | Your phone receives **"Sam is still unreachable"** with Alex's details |

7. Tap Sam in the member list to see the reason and last known details.
8. Bring Sam back: in the browser, send `POST /groups/{groupId}/check-in` with
   `{"battery": 10, "signal": "good"}`. Sam changes to **Low battery**. With a 1-minute interval,
   Sam goes quiet again shortly afterwards.
9. Optional: simulate Telstra reporting a lost connection with
   `POST /webhooks/telstra_loss_of_connectivity`, filling in `group` and `phone`.

**Try the map**

10. Open **Maps** and press **Demo walk**: in about a minute, a simulated hiker walks into a
    predicted dead zone at Lerderderg Gorge and back.
11. Search for a starting point and destination inside the dashed box to see a walking route, with
    the stretches that have no predicted 4G.
12. End the trip from the group screen when you have finished.

---

## What the app does

### Trips and check-ins

- Create a group (one group is one trip) and share its 6-character code.
- The leader starts and ends the trip and sets the check-in interval (1 to 1440 minutes, default 5).
- Phones check in on their own. A background service keeps going with the screen off or the app
  swiped away.
- Each check-in carries battery, charging, battery saver, last position, and either the Wi-Fi
  strength or the mobile radio reading.
- With no connection, check-ins are queued on the phone and sent later, dated by when they were taken.

### Member status

| Shown as | Rule | Sends alerts? |
|---|---|---|
| **Unreachable** (missed check-in) | No check-in within the interval plus 30 seconds | Yes |
| **Unreachable** (network report) | Telstra reports the phone lost connection, with no check-in since | Yes |
| **Low battery** | 15% or less at the last check-in | No |
| **Weak** / **No signal** | Signal tier is weak or none | No |
| **Good** / **Fair** / **Unavailable** | Otherwise, by signal tier | No |

### Alerts

```mermaid
flowchart LR
    A[Hiker goes quiet] -->|straight away| B[Reminder to that hiker]
    B -->|2 minutes| C[Alert to the rest of the group]
    C -->|30 minutes in total| D[Leader gets the emergency contact]
```

- If the leader is the one who is unreachable, everyone else gets the 30-minute alert.
- Each alert is sent once per incident. A failed push is retried for up to 6 hours, only while the
  problem still exists.
- If the server itself was down, hikers get extra time before being counted as missing.
- When someone who missed a check-in reconnects, the group sees when.

### Coverage map and outages

| On the map | Meaning |
|---|---|
| Red shading | Predicted dead zone: no 4G (including spots with 5G only) |
| Plain map inside the dashed box | Predicted 4G coverage |
| Grey outside the box | No data |
| Orange shading | Telstra reports an outage or maintenance affecting 4G now |

- Coverage is Telstra's **modelled** outdoor coverage as at 31 January 2026, published by the ACCC,
  for **Melbourne to Lerderderg Gorge**. It is a prediction, not a measurement. Shaded corners are
  rounded for drawing only, by at most 40 m; status checks use the exact shapes.
- Coverage lookups are stored in the app and work offline. The background map, search, routing and
  outage checks need a connection.
- Outages come from Telstra's IoT Network Availability API, checked by suburb (your own, a tapped
  spot, or up to 12 along a route).
- "No reported outages" says nothing about signal. A failed check shows "Couldn't check", never "no
  outages".

---

## Run from source

### Requirements

| Tool | Version | Used for |
|---|---|---|
| Python | **3.11 or newer** (tested with 3.12 and 3.14) | Backend |
| Node.js | **22.13+**, 24.3+ or 26 | Mobile app |
| Android Studio | Current release | Android SDK and emulator |
| Android SDK | Platform 37, Build-Tools 37.0.0, NDK 27.1.12297006 | Building the app (Gradle can fetch missing parts once licences are accepted) |
| JDK | 17 (React Native's recommendation); 26 also builds | Building the app |

You only need Python to run the backend.

```bash
git clone https://github.com/andrewadi24/telstra-hackathon.git
cd telstra-hackathon
```

### Backend

```bash
cd backend
python3 --version                   # must be 3.11+ (the Python that ships with macOS is older)
python3 -m venv .venv
source .venv/bin/activate           # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                # Windows: copy .env.example .env
flask --app run run                 # serves this computer only, on port 5000
```

Check it: <http://localhost:5000/api/health> returns `{"status":"ok"}`, and the interactive API docs
are at <http://localhost:5000/api/swagger/> (the page loads its viewer from the internet). The
database is created automatically.

**Telstra features are optional.** Everything else works with the `.env` file left as copied.

| Setting in `backend/.env` | Enables | Without it |
|---|---|---|
| `TELSTRA_CLIENT_ID`, `TELSTRA_CLIENT_SECRET` | Outage checks (needs the scope `iot-naap-network-availability:read`) | The map says it couldn't check |
| `TELSTRA_LOCATION_TOKEN` | Sandbox location lookup (not used by the app) | That route answers 503 |

`python run.py` also works, but it starts Flask's debugger and listens on your whole network, so
use it only on a network you trust.

To simulate a Telstra lost-connection report against your local server, run this from `backend/` in a
second terminal with the virtual environment active. The group ID comes from `GET /groups`.

```bash
python -m app.loss_of_connectivity <group id> +61400123987
```

### Mobile app

1. In Android Studio, install the SDK parts listed above.
2. Set `ANDROID_HOME`. On macOS: `export ANDROID_HOME="$HOME/Library/Android/sdk"`
3. Connect a phone with **USB debugging** on (check with `"$ANDROID_HOME/platform-tools/adb" devices`),
   or start an emulator.
4. Install and run, choosing **one** backend:

```bash
cd mobile
npm install

# A) Use the live server (simplest)
EXPO_PUBLIC_API_URL=https://hackathon.justinhadinata.com npx expo run:android

# B) Use your local backend (keep the backend running)
"$ANDROID_HOME/platform-tools/adb" reverse tcp:5000 tcp:5000
EXPO_PUBLIC_API_URL=http://localhost:5000 npx expo run:android
```

On Windows PowerShell, set the variable first: `$env:EXPO_PUBLIC_API_URL="..."`, then run
`npx expo run:android`.

The first build downloads Gradle and Android libraries, so allow extra time. Leave the terminal
open: it serves the app's JavaScript.

### Tests

```bash
cd backend && source .venv/bin/activate && pytest      # 193 tests: rules, alerts, API
cd mobile && node --test tests/*.test.mjs              # 36 tests: map, coverage, member status
```

Run each line from the repository root.

---

## How it works

```mermaid
flowchart LR
    P[Android app<br/>+ background service] -->|check-ins| S[Flask API<br/>status rules]
    S --> DB[(SQLite)]
    S -->|alerts via Expo and Firebase| P
    T[Telstra APIs] <-->|outages, connectivity webhook| S
    M[Bundled ACCC<br/>coverage data] --> P
```

| Part | Technology | Where |
|---|---|---|
| Mobile app | React Native 0.88, Expo SDK 58, JavaScript | [`mobile/`](mobile/) |
| Background check-ins | Kotlin foreground service | [`mobile/modules/heartbeat/`](mobile/modules/heartbeat/) |
| Signal readings | Kotlin module (RSRP and RSRQ) | [`mobile/modules/telephony/`](mobile/modules/telephony/) |
| Map | MapLibre with OpenFreeMap tiles | [`mobile/src/screens/MapsScreen.js`](mobile/src/screens/MapsScreen.js) |
| API | Flask, SQLite, gunicorn, Caddy (HTTPS), Docker | [`backend/`](backend/) |
| Status rules | The whole rule book | [`backend/app/status.py`](backend/app/status.py) |
| Alerts and delivery | 15-second timer, push retries | [`alerts.py`](backend/app/alerts.py), [`push.py`](backend/app/push.py) |
| Coverage data build | Python scripts | [`scripts/coverage/`](scripts/coverage/), [data notes](data/README.md) |

<details>
<summary><strong>How the signal tier is worked out</strong></summary>

An active Wi-Fi connection takes priority: below 30% strength is weak, below 65% fair, otherwise
good.

On mobile data, the tier is a score from RSRP (how strong the tower is, 75%) and RSRQ (how clean the
signal is, 25%):

```text
score   = 100 * (0.75 * power + 0.25 * quality)
power   = RSRP from 0 at -130 dBm to 1 at -80 dBm
quality = RSRQ from 0 at -20 dB  to 1 at -10 dB     (-12 dB if the phone gives none)
```

| Score | Tier | With a typical RSRQ, about |
|---|---|---|
| 70 or more | good | -97 dBm or stronger |
| 55 to 70 | fair | -107 to -97 dBm |
| 35 to 55 | weak | -120 to -107 dBm |
| below 35 | none | weaker than -120 dBm |

A phone that is powered off, out of service or limited to emergency calls is "none". With no usable
radio reading, the app's own network estimate is used, otherwise the tier is "unavailable". The
cut-offs are based on published figures and have not been calibrated in the field.
</details>

---

## What is real and what is simulated

| Feature | Status |
|---|---|
| Check-ins, status rules, push alerts | Real |
| Phone signal, battery and position | Real readings from the phone |
| Coverage map | Real published data, but a **model**, for one demo area |
| Telstra outage checks | Real API calls when the server has Telstra credentials |
| Telstra loss-of-connectivity | The webhook works, but numbers are **not yet subscribed** with Telstra, so reports are sent by hand |
| Demo walk | **Simulated** hiker and **made-up** maintenance, labelled as such. It sends nothing. |

## Known limitations

- It does not contact emergency services or send SMS, and it does not message the emergency contact
  itself. It is not a substitute for a personal locator beacon.
- It does not yet tell an expected dead zone apart from real trouble when deciding whether to alert.
- A phone with no signal receives alerts late. Check-ins stop after a restart or force-stop until the
  app is opened again, and the background service costs battery.
- The **Ping** button on a member is a placeholder: it shows as sent but sends nothing.
- There are no screens yet for leaving a group, removing a member or editing your profile.
- Prototype security: phone numbers are not verified, login and group codes are not rate-limited, the
  Telstra webhook and sandbox location lookup need no login, and the server also accepts plain HTTP.
  **Do not enter sensitive information.**

## Troubleshooting

| Problem | Fix |
|---|---|
| `No matching distribution found` during `pip install` | Your Python is too old. Create the virtual environment with 3.11 or newer. |
| Port 5000 is in use, or returns 403 on macOS | Turn off **AirPlay Receiver** (System Settings → General → AirDrop & Handoff), or stop the other program |
| "Unable to reach the trip server" with a local backend | Check the backend is running, repeat the `adb reverse` command, and set `EXPO_PUBLIC_API_URL` |
| Installing fails because the app already exists | Uninstall the other copy first. The APK and your own build are signed differently. |
| `SDK location not found` | Set `ANDROID_HOME` |
| No notifications | Allow notifications, and set the app's battery use to **Unrestricted** |
| Check-ins stop in the background | Finish the setup screen. Samsung, Xiaomi and Oppo may also put apps to sleep. |
| Position stays old with the screen off | Turn **Battery Saver** off. It can stop GPS updates. |

## Project layout

```text
.
├── mobile/    # Android app, native Kotlin modules and tests
├── backend/   # Flask API, tests and Docker setup
├── data/      # Coverage data for the demo area
├── scripts/   # Server setup and the coverage data build
└── docs/      # Deployment and release guide
```

Deploying and releasing are covered in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Data and attribution

- Coverage: Australian Competition and Consumer Commission (ACCC), Mobile Infrastructure Report data
  release, Telstra data as at 31 January 2026,
  [CC BY 2.5 AU](https://creativecommons.org/licenses/by/2.5/au/). Clipped, merged and simplified.
  Coverage is modelled.
- Suburb boundaries: Australian Bureau of Statistics, ASGS Edition 3 (2021),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Clipped and simplified; postcodes are
  ABS postal areas.
- Map data and the demo walk path © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors. Tiles by [OpenFreeMap](https://openfreemap.org/), search by
  [Nominatim](https://nominatim.org/), walking routes by
  [FOSSGIS](https://routing.openstreetmap.de/about.html).
