#!/usr/bin/env bash
# One-shot VPS + GitHub setup. Run from your own computer, in the repo:
#
#   ./scripts/bootstrap-vps.sh <vps-user>        e.g. ./scripts/bootstrap-vps.sh root
#
# It will:
#   1. create a dedicated deploy SSH key (./deploy_key, git-ignored)
#   2. authorise it on the VPS (asks for your VPS password once)
#   3. run backend/deploy/setup-server.sh on the VPS (installs Docker, etc.)
#   4. set the VPS_USER and VPS_SSH_KEY GitHub secrets (if the gh CLI is logged in)
set -euo pipefail

VPS_USER="${1:?usage: ./scripts/bootstrap-vps.sh <vps-user>}"
VPS_HOST="${VPS_HOST:-31.220.63.39}"
cd "$(git rev-parse --show-toplevel)"
KEY="./deploy_key"

if [ ! -f "$KEY" ]; then
  echo "==> Creating deploy key $KEY"
  ssh-keygen -t ed25519 -f "$KEY" -N "" -C "github-actions-deploy" >/dev/null
fi

echo "==> Authorising deploy key on $VPS_USER@$VPS_HOST (enter your VPS password if asked)"
ssh-copy-id -i "$KEY.pub" "$VPS_USER@$VPS_HOST"

echo "==> Running server setup on the VPS"
scp -i "$KEY" backend/deploy/setup-server.sh "$VPS_USER@$VPS_HOST:~/setup-server.sh"
ssh -t -i "$KEY" "$VPS_USER@$VPS_HOST" 'bash ~/setup-server.sh'

echo "==> Checking docker works for $VPS_USER with a fresh login"
ssh -i "$KEY" "$VPS_USER@$VPS_HOST" 'docker ps >/dev/null && echo "    docker OK"'

if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  echo "==> Setting GitHub Actions secrets"
  gh secret set VPS_USER --body "$VPS_USER"
  gh secret set VPS_SSH_KEY < "$KEY"
  echo "    VPS_USER and VPS_SSH_KEY set"
else
  echo
  echo "gh CLI not logged in. Add these in GitHub -> Settings -> Secrets and variables -> Actions:"
  echo "  VPS_USER    = $VPS_USER"
  echo "  VPS_SSH_KEY = (paste the whole contents of $KEY)"
fi

echo
echo "All set. Deploy with:"
echo "  git tag backend-v0.1.0 && git push origin backend-v0.1.0"
