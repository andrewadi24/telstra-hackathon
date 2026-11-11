#!/usr/bin/env bash
# One-time VPS setup for the Flask backend. Run ON THE VPS as the deploy user
# (a user with sudo), e.g.:
#   scp backend/deploy/setup-server.sh deploy@31.220.63.39:~ && ssh deploy@31.220.63.39 'bash setup-server.sh'
#
# Afterwards, pushing a tag like backend-v0.1.0 deploys automatically.
set -euo pipefail

APP_DIR=/opt/telstra-hackathon/backend
SERVICE=telstra-backend
DEPLOY_USER="$(whoami)"

echo "==> Installing system packages"
sudo apt-get update -y
sudo apt-get install -y python3 python3-venv python3-pip nginx rsync curl

echo "==> Creating $APP_DIR owned by $DEPLOY_USER"
sudo mkdir -p "$APP_DIR"
sudo chown -R "$DEPLOY_USER":"$DEPLOY_USER" /opt/telstra-hackathon

if [ ! -f "$APP_DIR/.env" ]; then
  echo "==> Creating empty $APP_DIR/.env (fill in real secrets later)"
  cat > "$APP_DIR/.env" <<EOF
SECRET_KEY=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
CORS_ORIGINS=*
TELSTRA_CLIENT_ID=
TELSTRA_CLIENT_SECRET=
EOF
  chmod 600 "$APP_DIR/.env"
fi

echo "==> Installing systemd service"
sudo tee /etc/systemd/system/$SERVICE.service >/dev/null <<EOF
[Unit]
Description=Telstra Hackathon Flask backend (gunicorn)
After=network.target

[Service]
User=$DEPLOY_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_DIR/.env
ExecStart=$APP_DIR/.venv/bin/gunicorn --workers 2 --bind 127.0.0.1:8000 run:app
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable $SERVICE

echo "==> Allowing $DEPLOY_USER to restart the service without a password"
echo "$DEPLOY_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart $SERVICE, /usr/bin/systemctl status $SERVICE" \
  | sudo tee /etc/sudoers.d/$SERVICE >/dev/null
sudo chmod 440 /etc/sudoers.d/$SERVICE

echo "==> Configuring nginx (port 80 -> gunicorn :8000)"
sudo tee /etc/nginx/sites-available/$SERVICE >/dev/null <<'EOF'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF
sudo ln -sf /etc/nginx/sites-available/$SERVICE /etc/nginx/sites-enabled/$SERVICE
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

if command -v ufw >/dev/null && sudo ufw status | grep -q active; then
  sudo ufw allow 'Nginx HTTP'
fi

echo "==> Done. Push a backend-v* tag to deploy."
