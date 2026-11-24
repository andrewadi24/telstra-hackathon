#!/usr/bin/env bash
# One-time VPS setup for the Dockerised Flask backend. Run ON THE VPS as the
# deploy user (a user with sudo), e.g.:
#   scp backend/deploy/setup-server.sh <user>@31.220.63.39:~ && ssh <user>@31.220.63.39 'bash setup-server.sh'
#
# Afterwards, pushing a tag like backend-v0.1.0 deploys automatically.
set -euo pipefail

APP_DIR=/opt/telstra-hackathon/backend
DEPLOY_USER="$(whoami)"
if [ "$(id -u)" -eq 0 ]; then SUDO=""; else SUDO="sudo"; fi

if ! command -v docker >/dev/null; then
  echo "==> Installing Docker Engine + Compose plugin"
  curl -fsSL https://get.docker.com | $SUDO sh
fi

echo "==> Starting Docker on boot (so containers come back after a reboot)"
$SUDO systemctl enable --now docker

echo "==> Letting $DEPLOY_USER run docker without sudo"
$SUDO usermod -aG docker "$DEPLOY_USER"

# Clean up the earlier non-Docker setup if it was installed (frees port 80)
if systemctl list-unit-files | grep -q '^telstra-backend.service'; then
  echo "==> Removing old systemd service"
  $SUDO systemctl disable --now telstra-backend || true
  $SUDO rm -f /etc/systemd/system/telstra-backend.service /etc/sudoers.d/telstra-backend
  $SUDO systemctl daemon-reload
fi
if systemctl is-active --quiet nginx 2>/dev/null; then
  echo "==> Stopping host nginx (Caddy in Docker serves ports 80 and 443)"
  $SUDO systemctl disable --now nginx
fi

echo "==> Creating $APP_DIR owned by $DEPLOY_USER"
$SUDO mkdir -p "$APP_DIR"
$SUDO chown -R "$DEPLOY_USER":"$DEPLOY_USER" /opt/telstra-hackathon
rm -rf "$APP_DIR/.venv"

if [ ! -f "$APP_DIR/.env" ]; then
  echo "==> Creating $APP_DIR/.env (fill in real secrets later)"
  cat > "$APP_DIR/.env" <<EOF
SECRET_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
CORS_ORIGINS=*
TELSTRA_CLIENT_ID=
TELSTRA_CLIENT_SECRET=
EOF
  chmod 600 "$APP_DIR/.env"
fi

if command -v ufw >/dev/null && $SUDO ufw status | grep -q active; then
  $SUDO ufw allow 80/tcp
  $SUDO ufw allow 443/tcp
fi

echo "==> Done. Log out and back in once (for the docker group), then push a backend-v* tag to deploy."
