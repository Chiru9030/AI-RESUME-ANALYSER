import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { loadConfig } from '../src/config/env.js';
import { SqliteBackend } from '../src/db/storage.js';
import { analyzeResumeDeterministic } from '../src/services/ats-engine.js';
import { analyzeResumeWithAi } from '../src/services/gemini-analyzer.js';
import { extractTextFromUpload } from '../src/services/resume-parser.js';

describe('AI Resume Analyzer V1', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function createTestServer(opts?: { fetchImpl?: typeof fetch; geminiApiKey?: string; rateLimitMax?: number }) {
    const dir = mkdtempSync(join(tmpdir(), 'resume-analyser-test-'));
    dirs.push(dir);
    const config = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test_jwt_secret_minimum_thirty_two_chars',
      SQLITE_PATH: join(dir, 'test.db'),
      ALLOWED_ORIGINS: 'http://localhost:8080',
      GEMINI_API_KEY: opts?.geminiApiKey,
      RATE_LIMIT_MAX: String(opts?.rateLimitMax ?? 50),
    });
    const storage = new SqliteBackend(config.sqlitePath);
    const app = createApp({ config, storage, fetchImpl: opts?.fetchImpl });
    return { app, storage, config };
  }

  it('scores technical skills, quantification metrics, and JD gaps deterministically', () => {
    const resume = `
      Senior Backend Engineer
      Summary: Architected and built scalable TypeScript, Node.js, PostgreSQL, Docker, and Kubernetes backend microservices for payment and telemetry workloads.
      Experience: Reduced API p99 latency by 45% (from 120ms to 66ms) across 500k daily requests, automated CI/CD pipelines via GitHub Actions, and improved test reliability by 3x across 12 services.
      Skills: TypeScript, PostgreSQL, Docker, Kubernetes, Vitest, REST, Unit Testing, Git.
      Projects: Engineered open-source double-entry payment ledger with comprehensive unit testing and containerized deployment.
      Education: B.Tech Computer Science and Engineering.
    `;
    const jd = 'Looking for TypeScript, PostgreSQL, Kubernetes, Redis, Terraform, and Unit Testing experience.';
    const res = analyzeResumeDeterministic(resume, jd);

    expect(res.source).toBe('deterministic');
    expect(res.atsScore).toBeGreaterThanOrEqual(75);
    expect(res.matchedSkills).toContain('typescript');
    expect(res.matchedSkills).toContain('postgresql');
    expect(res.missingSkills).toContain('redis');
    expect(res.missingSkills).toContain('terraform');
    expect(res.quantificationScore).toBeGreaterThan(20);
  });

  it('enriches analysis via Gemini gemini-3.5-flash-lite and falls back cleanly on error', async () => {
    const sampleResume = 'Experience: Engineered Python, FastAPI, Docker, and SQL pipelines reducing ETL runtime by 40% across 200k rows. Education: B.Tech CS. Skills: Python, Docker, SQL.';
    const okFetch: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      expect(parsed.model).toBe('gemini-3.5-flash-lite');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Strong Python and FastAPI infrastructure profile with measurable runtime impact.',
                  strengths: ['Delivered 40% ETL runtime improvement using Python and Docker.'],
                  recommendations: ['Add automated pytest coverage benchmarks and Kubernetes readiness probes.'],
                  missingSkills: ['kubernetes', 'pytest'],
                  jobFit: 'Strong backend data engineering fit (82% core match).',
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const aiRes = await analyzeResumeWithAi(sampleResume, 'Python Docker Kubernetes pytest', {
      geminiApiKey: 'dummy-gemini-key',
      fetchImpl: okFetch,
    });
    expect(aiRes.source).toBe('ai');
    expect(aiRes.provider).toBe('gemini:gemini-3.5-flash-lite');
    expect(aiRes.recommendations[0]).toContain('pytest');

    const failFetch: typeof fetch = async () => new Response('rate limit', { status: 429 });
    const fallbackRes = await analyzeResumeWithAi(sampleResume, 'Python Docker Kubernetes', {
      geminiApiKey: 'dummy-gemini-key',
      fetchImpl: failFetch,
    });
    expect(fallbackRes.source).toBe('deterministic');
    expect(fallbackRes.provider).toBe('deterministic-ats');
  });

  it('enforces JWT auth, CORS allowlist, Zod validation, SQLite persistence, and rate limiting over HTTP', async () => {
    const { app, storage } = createTestServer({ rateLimitMax: 20 });
    await storage.migrate();

    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(200);

      // Unauthenticated access blocked
      const unauth = await fetch(`${base}/api/analyses`);
      expect(unauth.status).toBe(401);

      // Disallowed CORS preflight rejected
      const badCors = await fetch(`${base}/api/analyze`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.net' },
      });
      expect(badCors.status).toBe(403);
      expect(badCors.headers.get('access-control-allow-origin')).toBeNull();

      // Register & receive JWT
      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'ada@example.com',
          password: 'StrongPassword!123',
          fullName: 'Ada Lovelace',
        }),
      });
      expect(regRes.status).toBe(201);
      const { token } = (await regRes.json()) as { token: string };
      expect(token.split('.')).toHaveLength(3);

      // Validation error on empty analyze request
      const badAnalyze = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ resumeText: '' }),
      });
      expect(badAnalyze.status).toBe(400);

      // Persist analysis from base64 plain text upload
      const resumeB64 = Buffer.from(
        'Summary: Backend engineer using TypeScript, Node.js, PostgreSQL, Docker, Kubernetes, and Vitest.\nExperience: Reduced latency by 30% over 100ms SLA.\nSkills: TypeScript, Docker, SQL\nEducation: B.Tech',
        'utf8',
      ).toString('base64');

      const analyzeRes = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          fileName: 'ada-cv.txt',
          mimeType: 'text/plain',
          fileBase64: resumeB64,
          jobDescription: 'Seeking TypeScript, Docker, PostgreSQL, Vitest engineer.',
        }),
      });
      expect(analyzeRes.status).toBe(201);
      const created = (await analyzeRes.json()) as { analysis: { atsScore: number }; record: { id: string } };
      expect(created.analysis.atsScore).toBeGreaterThan(60);

      // History retrieval & deletion
      const listRes = await fetch(`${base}/api/analyses`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { analyses: Array<{ id: string }> };
      expect(listed.analyses).toHaveLength(1);
      expect(listed.analyses[0]!.id).toBe(created.record.id);

      const delRes = await fetch(`${base}/api/analyses/${created.record.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(delRes.status).toBe(200);

      const metricsRes = await fetch(`${base}/metrics`);
      const metricsBody = await metricsRes.text();
      expect(metricsBody).toContain('resume_analyser_scans_total 1');
    } finally {
      server.close();
      await storage.close();
    }
  });

  it('parses valid PDF uploads, rejects corrupt PDFs with 400, enforces login/IDOR/409/rate-limits & prod JWT checks', async () => {
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'too_short' })).toThrow(/JWT_SECRET/);

    // Construct a minimal syntactically valid single-page PDF containing readable text
    const streamContent = 'BT /F1 12 Tf 72 720 Td (Senior TypeScript PostgreSQL Docker Engineer improved speed 45% across 100+ APIs) Tj ET';
    const objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
      '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      `5 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'utf8'));
      pdf += obj;
    }
    const xrefPos = Buffer.byteLength(pdf, 'utf8');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

    const extracted = await extractTextFromUpload({
      fileName: 'candidate.pdf',
      mimeType: 'application/pdf',
      fileBase64: Buffer.from(pdf, 'utf8').toString('base64'),
    });
    expect(extracted.text).toContain('PostgreSQL');
    expect(extracted.text).toContain('45%');

    const { app, storage } = createTestServer({ rateLimitMax: 6 });
    await storage.migrate();
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Corrupt PDF must return 400 (never 500)
      const regA = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'usera@example.com', password: 'StrongPassword!1', fullName: 'User A' }),
      });
      const tokA = ((await regA.json()) as { token: string }).token;

      // Duplicate registration returns 409
      const dupRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'usera@example.com', password: 'StrongPassword!1', fullName: 'User A' }),
      });
      expect(dupRes.status).toBe(409);

      // Login + /api/auth/me
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'usera@example.com', password: 'StrongPassword!1' }),
      });
      expect(loginRes.status).toBe(200);
      const meRes = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${tokA}` } });
      expect(meRes.status).toBe(200);

      // Corrupt PDF returns 400
      const badPdf = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokA}` },
        body: JSON.stringify({
          fileName: 'corrupt.pdf',
          mimeType: 'application/pdf',
          fileBase64: Buffer.from('%PDF-1.4 invalid garbage bytes', 'utf8').toString('base64'),
        }),
      });
      expect(badPdf.status).toBe(400);

      // Quantification score accurately detects % and +
      const okAnl = await fetch(`${base}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokA}` },
        body: JSON.stringify({
          resumeText:
            'Summary: Engineered PostgreSQL, TypeScript, and Helm systems.\nExperience: Cut p99 latency 45% across 100+ endpoints and 10k users.\nSkills: TypeScript, Helm, Zod\nEducation: B.Tech',
        }),
      });
      expect(okAnl.status).toBe(201);
      const okPayload = (await okAnl.json()) as { analysis: { quantificationScore: number }; record: { id: string } };
      expect(okPayload.analysis.quantificationScore).toBeGreaterThanOrEqual(40);

      const getOne = await fetch(`${base}/api/analyses/${okPayload.record.id}`, {
        headers: { Authorization: `Bearer ${tokA}` },
      });
      expect(getOne.status).toBe(200);

      // Cross-tenant IDOR isolation
      const regB = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'userb@example.com', password: 'StrongPassword!2', fullName: 'User B' }),
      });
      const tokB = ((await regB.json()) as { token: string }).token;
      const idorRes = await fetch(`${base}/api/analyses/${okPayload.record.id}`, {
        headers: { Authorization: `Bearer ${tokB}` },
      });
      expect(idorRes.status).toBe(404);

      // Rate limit 429 check on User A
      const rlStatuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await fetch(`${base}/api/analyses`, { headers: { Authorization: `Bearer ${tokA}` } });
        rlStatuses.push(r.status);
      }
      expect(rlStatuses).toContain(429);
    } finally {
      server.close();
      await storage.close();
    }
  });

  it('rejects oversized uploads cleanly without crashing', async () => {
    await expect(
      extractTextFromUpload({
        fileName: 'huge.txt',
        resumeText: 'A'.repeat(2000),
        maxBytes: 1000,
      }),
    ).rejects.toThrow(/exceeds maximum size limit/);
  });
});
