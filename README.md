# AI Resume Analyzer V1 — Enterprise ATS & Career Intelligence Platform

[![CI Pipeline](https://github.com/Chiru9030/AI-RESUME-ANALYSER/actions/workflows/ci.yml/badge.svg)](https://github.com/Chiru9030/AI-RESUME-ANALYSER/actions/workflows/ci.yml)
[![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](src/api/server.ts)
[![SQLite WAL / PostgreSQL](https://img.shields.io/badge/Database-SQLite%20WAL%20%7C%20PostgreSQL-4169E1?logo=postgresql&logoColor=white)](src/db/storage.ts)
[![Docker](https://img.shields.io/badge/Docker-Non--Root_UID_1000-2496ED?logo=docker&logoColor=white)](Dockerfile)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-Hardened-326CE5?logo=kubernetes&logoColor=white)](k8s/deployment.yaml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An API-first, production-hardened **ATS Resume Analyzer & Job Match Engine** written in **TypeScript**, **Express**, and **Node.js 22**, backed by **SQLite WAL** (local/zero-setup) or **PostgreSQL** (`DATABASE_URL` / Neon), server-side PDF extraction (`pdfjs-dist`), JWT authentication (`scrypt` + HMAC-SHA256), and hybrid **Gemini (`gemini-3.5-flash-lite`) + deterministic NLP ATS scoring**.

---

## Live Demo & Screenshot

![AI Resume Analyzer Live Demo](docs/demo.gif)

![AI Resume Analyzer Workspace](docs/screenshot.png)

---

## Core Architecture

```mermaid
flowchart LR
    UI["Browser Workspace (CSP Strict HTML/JS)"] -->|HTTPS + Bearer JWT| API["Express API + Zod + Rate Limiter"]
    API -->|PDF / TXT| PARSER["Server-Side Parser (pdfjs-dist)"]
    PARSER --> ATS["Deterministic 57-Skill ATS Engine"]
    ATS -->|Optional Enrich| AI["Gemini 3.5 Flash Lite / Groq Fallback"]
    API --> DB[("SQLite WAL / PostgreSQL")]
```

```
src/
├── config/env.ts              # Zod-safe environment parsing, CORS allowlists, rate-limit settings
├── db/storage.ts              # Dual SqliteBackend (WAL + FK) & PostgresBackend (`users`, `analyses`)
├── auth/auth.service.ts       # Per-user salted scrypt password hashing + timing-safe HS256 JWT
├── services/
│   ├── resume-parser.ts       # Server-side PDF (`pdfjs-dist` legacy workerless) & plain-text parser
│   ├── ats-engine.ts          # Deterministic 55+ skill taxonomy, metric quantification & section scorer
│   └── gemini-analyzer.ts     # Structured Gemini (`gemini-3.5-flash-lite`) + Groq enrichment & fallback
├── shared/logger.ts           # Single-line structured JSON logger
├── api/server.ts              # Express HTTP router, strict CSP/CORS headers, Zod schemas, rate limiter
└── main.ts                    # Entrypoint-guarded startup & graceful SIGINT/SIGTERM shutdown
public/
├── index.html                 # Zero-CDN CSP-strict single-page workspace
├── app.js                     # XSS-safe DOM manipulation (`textContent` / `createElement` only)
└── style.css                  # Responsive dark UI styling
```

---

## API Endpoints

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/health`, `/healthz` | Public | Process liveness probe |
| `GET` | `/readyz` | Public | Live DB connectivity check + AI provider readiness |
| `GET` | `/metrics` | Public | Prometheus-compatible request, error & scan counters |
| `POST` | `/api/auth/register` | Public | Create user account (returns JWT) |
| `POST` | `/api/auth/login` | Public | Verify credentials (returns JWT) |
| `GET` | `/api/auth/me` | Bearer JWT | Return authenticated user profile |
| `POST` | `/api/analyze` | Bearer JWT | Parse PDF/text upload + score resume & persist report |
| `GET` | `/api/analyses` | Bearer JWT | List saved analysis reports (sorted newest first) |
| `GET` | `/api/analyses/:id` | Bearer JWT | Fetch a specific analysis report |
| `DELETE` | `/api/analyses/:id` | Bearer JWT | Delete an owned analysis report |

---

## Setup & Installation

### 1. Local Development
```bash
cp .env.example .env
npm install
npm run typecheck
npm test
npm run dev
# Open http://localhost:8080
```

### 2. Docker & Docker Compose (PostgreSQL 16 + Non-Root Container)
```bash
POSTGRES_PASSWORD=strong_local_pw JWT_SECRET=$(openssl rand -hex 32) docker compose up --build
```

### 3. Kubernetes, Cloud & VM Deployment
- **Kubernetes**: Provision [`k8s/secret.example.yaml`](k8s/secret.example.yaml) first, then apply [`k8s/deployment.yaml`](k8s/deployment.yaml) (`ConfigMap`, non-root `readOnlyRootFilesystem: true` Deployment with `livenessProbe` `/healthz` and `readinessProbe` `/readyz`, Service).
- **Render**: Deploy cleanly via [`render.yaml`](render.yaml) (free Docker web service targeting `/readyz`).
- **Ubuntu VM**: Provision Docker + systemd unit via [`deploy/vm/provision.sh`](deploy/vm/provision.sh).

---

## Environment Variables

See [`.env.example`](.env.example):
- `PORT` (default `8080`), `NODE_ENV` (`development` | `production`)
- `JWT_SECRET` (required `>= 32` chars when `NODE_ENV=production`)
- `ALLOWED_ORIGINS` (comma-separated strict CORS allowlist)
- `SQLITE_PATH` (default `./data/resume-analyser.db`) or `DATABASE_URL` + `POSTGRES_SSL`
- `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `GROQ_API_KEY`
- `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_SEC`

---

## Testing & Verification

Run automated unit and HTTP integration tests:
```bash
npm run typecheck
npm test
npm run build
```

Test coverage (`tests/resume.test.ts`):
- Deterministic ATS skill extraction, quantification density, section structure & job-description gap scoring.
- Hybrid `gemini-3.5-flash-lite` structured JSON enrichment and offline fallback on HTTP 429/errors.
- Live HTTP Express + SQLite WAL integration covering `/healthz`, `/readyz`, `/metrics`, unauthenticated 401 enforcement, CORS 403 preflight blocking, `scrypt`/JWT registration & login, Zod validation, base64 resume analysis persistence, history listing & deletion, and 10 MB upload size guard.

## License

Released under the [MIT License](LICENSE).
