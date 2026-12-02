#!/usr/bin/env bash
set -euo pipefail

# Provision Ubuntu 24.04 VM with Docker + AI Resume Analyzer V1 systemd service
export DEBIAN_FRONTEND=noninteractive
apt-get update && apt-get install -y --no-install-recommends ca-certificates curl openssl

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

mkdir -p /opt/ai-resume-analyser/data
chown -R 1000:1000 /opt/ai-resume-analyser/data
cd /opt/ai-resume-analyser

if [ ! -f .env ]; then
  GENERATED_JWT="$(openssl rand -hex 32)"
  cat > .env <<EOC
NODE_ENV=production
PORT=8080
JWT_SECRET=$GENERATED_JWT
SQLITE_PATH=/app/data/resume-analyser.db
ALLOWED_ORIGINS=http://localhost:8080
GEMINI_MODEL=gemini-3.5-flash-lite
EOC
  chmod 600 .env
fi

cat > /etc/systemd/system/ai-resume-analyser.service <<'EOS'
[Unit]
Description=AI Resume Analyzer V1 Service
After=docker.service
Requires=docker.service

[Service]
Restart=always
RestartSec=5
WorkingDirectory=/opt/ai-resume-analyser
ExecStartPre=-/usr/bin/docker rm -f ai-resume-analyser
ExecStart=/usr/bin/docker run --rm --name ai-resume-analyser \
  --env-file /opt/ai-resume-analyser/.env \
  -p 8080:8080 \
  -v /opt/ai-resume-analyser/data:/app/data \
  ghcr.io/chiru9030/ai-resume-analyser:v1.0.0
ExecStop=/usr/bin/docker stop -t 10 ai-resume-analyser

[Install]
WantedBy=multi-user.target
EOS

systemctl daemon-reload
systemctl enable ai-resume-analyser
systemctl restart ai-resume-analyser
