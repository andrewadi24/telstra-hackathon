# Deployment and releases

For maintainers. To try or run the app, see the [main README](../README.md).

## Production setup

The API runs on a VPS with Docker Compose from `/opt/telstra-hackathon/backend`:
Caddy (automatic HTTPS on `hackathon.justinhadinata.com`, plain HTTP on `31.220.63.39` for older app
builds) in front of gunicorn, with SQLite on the `trip-data` volume.

Both containers use `restart: unless-stopped`, so they restart if they crash and come back after the
server reboots. The API container also has a health check (`docker compose ps` shows `healthy`).

Handy commands on the VPS (`cd /opt/telstra-hackathon/backend`):

```bash
docker compose ps                # status + health
docker compose logs -f api       # live logs
docker compose restart api       # manual restart
docker compose up -d             # apply a change to .env
```

The deploy does not copy `.env`. Edit it on the server. Its settings are listed in
`backend/.env.example`.

To try the API container on your own computer (without Caddy, which only answers for the production
addresses):

```bash
cd backend
docker build -t trip-api .
docker run --rm -p 5000:8000 trip-api        # http://localhost:5000/api/health
```

## Releasing

Releases are triggered by pushing a git tag. Tags must be unique, so bump the version each time
(`git tag --list` shows the ones already used).

| What | Command | Result |
|------|---------|--------|
| Deploy backend to VPS | `git tag backend-vX.Y.Z && git push origin backend-vX.Y.Z` | Tests run, code is synced to the VPS, `docker compose up -d --build` rebuilds and restarts the containers, health check at `https://hackathon.justinhadinata.com/api/health` |
| Production app build | `git tag mobile-vX.Y.Z && git push origin mobile-vX.Y.Z` | EAS production build (Android `.aab`, for Google Play) starts on expo.dev |

The mobile build can also be started manually from the Actions tab, with a choice of android / ios /
all. iOS is not supported by the app's features.

For an APK that installs directly on a phone:

```bash
cd mobile
npx eas-cli@latest build --platform android --profile preview
```

EAS keeps build downloads for a limited time. The expiry date is shown on the build page; update the
download link in the main README when you make a new build.

## One-time setup

### Backend / VPS

From your own computer, in the repository, one script does steps 1 to 3:

```bash
./scripts/bootstrap-vps.sh <vps-user>
```

Or by hand:

1. On the VPS, run the setup script once as a sudo-capable user (installs Docker, starts it on boot,
   adds you to the `docker` group, creates the app folder and a `.env`):
   ```bash
   scp backend/deploy/setup-server.sh <user>@31.220.63.39:~
   ssh <user>@31.220.63.39 'bash setup-server.sh'
   ```
   Log out and back in once so the `docker` group applies.
2. Create an SSH key just for deploys and authorise it on the VPS:
   ```bash
   ssh-keygen -t ed25519 -f deploy_key -N "" -C "github-actions"
   ssh-copy-id -i deploy_key.pub <user>@31.220.63.39
   ```
3. In GitHub → Settings → Secrets and variables → Actions, add:
   - `VPS_USER`: the VPS username
   - `VPS_SSH_KEY`: the contents of the private `deploy_key` file

Then put the real secrets in `/opt/telstra-hackathon/backend/.env` on the server.

### Mobile / EAS

1. Link the app to your Expo account once (adds `projectId` to `app.json`; commit that change):
   ```bash
   cd mobile
   npx eas-cli@latest login
   npx eas-cli@latest init
   ```
2. Create an access token at expo.dev → Account settings → Access tokens, and add it as the GitHub
   secret `EXPO_TOKEN`.
3. Push alerts need Firebase: `mobile/google-services.json` in the repository, and an FCM V1 service
   account key uploaded with `npx eas-cli@latest credentials`. Never commit that key.

> The server also answers over plain HTTP on its IP address, so release builds allow cleartext
> traffic (`expo-build-properties` in `app.json`). Once no older builds depend on it, remove the IP
> block from `backend/deploy/Caddyfile` and that setting.
