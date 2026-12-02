import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { AuthError, AuthService } from '../auth/auth.service.js';
import type { AppConfig } from '../config/env.js';
import type { StorageBackend } from '../db/storage.js';
import { analyzeResumeWithAi } from '../services/gemini-analyzer.js';
import { extractTextFromUpload, ResumeParseError } from '../services/resume-parser.js';
import { logger } from '../shared/logger.js';

const RegisterSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(180),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  fullName: z.string().trim().min(2, 'Full name is required').max(120),
});

const LoginSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(180),
  password: z.string().min(1, 'Password is required').max(128),
});

const AnalyzeSchema = z
  .object({
    fileName: z.string().trim().min(1).max(120).optional(),
    mimeType: z.string().trim().max(120).optional(),
    fileBase64: z.string().max(14_000_000).optional(),
    resumeText: z.string().max(400_000).optional(),
    jobDescription: z.string().max(25_000).optional(),
  })
  .refine(
    (v) => Boolean(v.resumeText?.trim()) || Boolean(v.fileBase64?.trim()),
    'Provide resumeText or fileBase64 for analysis',
  );

interface Bucket {
  count: number;
  resetAt: number;
}

export function createApp(deps: {
  config: AppConfig;
  storage: StorageBackend;
  fetchImpl?: typeof fetch;
}) {
  const { config, storage, fetchImpl } = deps;
  const auth = new AuthService(storage, config.jwtSecret);
  const app = express();
  app.disable('x-powered-by');

  const rlBuckets = new Map<string, Bucket>();
  let totalRequests = 0;
  let errorResponses = 0;
  let totalAnalyses = 0;

  const checkRate = (identity: string): { allowed: boolean; remaining: number; resetAt: number } => {
    const now = Date.now();
    if (rlBuckets.size > 5000) {
      for (const [k, v] of rlBuckets) {
        if (v.resetAt <= now) rlBuckets.delete(k);
      }
    }
    const existing = rlBuckets.get(identity);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + config.rateLimitWindowMs;
      rlBuckets.set(identity, { count: 1, resetAt });
      return { allowed: true, remaining: config.rateLimitMax - 1, resetAt };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= config.rateLimitMax,
      remaining: Math.max(0, config.rateLimitMax - existing.count),
      resetAt: existing.resetAt,
    };
  };

  // Security headers + strict CORS allowlist
  app.use((req: Request, res: Response, next: NextFunction) => {
    totalRequests += 1;
    const reqId = (req.headers['x-request-id'] as string | undefined) || `req_${randomUUID().slice(0, 12)}`;
    res.setHeader('X-Request-ID', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
    );

    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && !config.allowedOrigins.includes(origin) ? 403 : 204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '15mb' }));

  const rateLimitMiddleware = (scope: string) => (req: Request, res: Response, next: NextFunction) => {
    const authUser = (req as Request & { user?: { sub: string } }).user?.sub;
    const identity = authUser ? `${scope}:user:${authUser}` : `${scope}:ip:${req.ip || 'unknown'}`;
    const rl = checkRate(identity);
    res.setHeader('X-RateLimit-Limit', String(config.rateLimitMax));
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    if (!rl.allowed) {
      errorResponses += 1;
      res.status(429).json({ error: { code: 'rate_limited', message: 'Rate limit exceeded. Try again shortly.' } });
      return;
    }
    next();
  };

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    try {
      const claims = auth.authenticateHeader(req.headers.authorization);
      (req as Request & { user: typeof claims }).user = claims;
      next();
    } catch (err) {
      errorResponses += 1;
      const msg = err instanceof AuthError ? err.message : 'Unauthorized';
      res.status(err instanceof AuthError ? err.statusCode : 401).json({
        error: { code: 'unauthorized', message: msg },
      });
    }
  };

  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok', service: 'ai-resume-analyser', version: '1.0.0' });
  });
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'ai-resume-analyser', version: '1.0.0' });
  });

  app.get('/readyz', async (_req, res) => {
    try {
      await storage.ping();
      res.json({
        status: 'ready',
        database: 'ok',
        aiProvider: config.geminiApiKey ? `gemini:${config.geminiModel}` : config.groqApiKey ? 'groq' : 'deterministic-ats',
      });
    } catch {
      errorResponses += 1;
      res.status(503).json({ status: 'degraded', database: 'unreachable' });
    }
  });

  app.get('/metrics', (_req, res) => {
    res.type('text/plain').send(
      [
        '# HELP resume_analyser_requests_total Total HTTP requests processed',
        '# TYPE resume_analyser_requests_total counter',
        `resume_analyser_requests_total ${totalRequests}`,
        '# HELP resume_analyser_errors_total Total error responses',
        '# TYPE resume_analyser_errors_total counter',
        `resume_analyser_errors_total ${errorResponses}`,
        '# HELP resume_analyser_scans_total Completed resume analyses',
        '# TYPE resume_analyser_scans_total counter',
        `resume_analyser_scans_total ${totalAnalyses}`,
      ].join('\n') + '\n',
    );
  });

  app.post('/api/auth/register', rateLimitMiddleware('auth'), async (req, res, next) => {
    try {
      const parsed = RegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        errorResponses += 1;
        res.status(400).json({ error: { code: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid input' } });
        return;
      }
      const out = await auth.register(parsed.data);
      logger.info('user_registered', { userId: out.user.id });
      res.status(201).json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', rateLimitMiddleware('auth'), async (req, res, next) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        errorResponses += 1;
        res.status(400).json({ error: { code: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid input' } });
        return;
      }
      const out = await auth.login(parsed.data);
      logger.info('user_logged_in', { userId: out.user.id });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', requireAuth, async (req, res, next) => {
    try {
      const claims = (req as Request & { user: { sub: string } }).user;
      const user = await storage.getUserById(claims.sub);
      if (!user) {
        res.status(404).json({ error: { code: 'not_found', message: 'User account not found' } });
        return;
      }
      const { passwordHash: _omitted, ...safeUser } = user;
      res.json({ user: safeUser });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/analyze', requireAuth, rateLimitMiddleware('analyze'), async (req, res, next) => {
    try {
      const claims = (req as Request & { user: { sub: string } }).user;
      const parsed = AnalyzeSchema.safeParse(req.body);
      if (!parsed.success) {
        errorResponses += 1;
        res.status(400).json({ error: { code: 'validation_error', message: parsed.error.issues[0]?.message || 'Invalid input' } });
        return;
      }

      const extracted = await extractTextFromUpload({
        ...parsed.data,
        maxBytes: config.maxUploadBytes,
      });

      const analysis = await analyzeResumeWithAi(extracted.text, parsed.data.jobDescription ?? '', {
        geminiApiKey: config.geminiApiKey,
        geminiModel: config.geminiModel,
        groqApiKey: config.groqApiKey,
        fetchImpl,
      });

      const saved = await storage.saveAnalysis({
        id: `anl_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
        userId: claims.sub,
        fileName: extracted.fileName,
        resumeCharCount: extracted.text.length,
        jobDescriptionPreview: (parsed.data.jobDescription ?? '').trim().slice(0, 200),
        atsScore: analysis.atsScore,
        result: analysis,
      });

      totalAnalyses += 1;
      logger.info('resume_analysed', {
        analysisId: saved.id,
        userId: claims.sub,
        atsScore: saved.atsScore,
        source: analysis.source,
      });

      res.status(201).json({ analysis: saved.result, record: saved });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/analyses', requireAuth, rateLimitMiddleware('read'), async (req, res, next) => {
    try {
      const claims = (req as Request & { user: { sub: string } }).user;
      const rawLimit = Number.parseInt(String(req.query.limit ?? '25'), 10);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 25;
      const items = await storage.listAnalysesByUser(claims.sub, limit);
      res.json({ analyses: items });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/analyses/:id', requireAuth, rateLimitMiddleware('read'), async (req, res, next) => {
    try {
      const claims = (req as Request & { user: { sub: string } }).user;
      const id = String(req.params.id ?? '').trim();
      const item = await storage.getAnalysisById(id, claims.sub);
      if (!item) {
        res.status(404).json({ error: { code: 'not_found', message: 'Analysis report not found' } });
        return;
      }
      res.json({ record: item });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/analyses/:id', requireAuth, rateLimitMiddleware('write'), async (req, res, next) => {
    try {
      const claims = (req as Request & { user: { sub: string } }).user;
      const id = String(req.params.id ?? '').trim();
      const deleted = await storage.deleteAnalysis(id, claims.sub);
      if (!deleted) {
        res.status(404).json({ error: { code: 'not_found', message: 'Analysis report not found' } });
        return;
      }
      res.json({ deleted: true, id });
    } catch (err) {
      next(err);
    }
  });

  const publicDir = resolve(process.cwd(), 'public');
  if (existsSync(publicDir)) {
    app.use(express.static(publicDir, { extensions: ['html'] }));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    errorResponses += 1;
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({ error: { code: 'auth_error', message: err.message } });
      return;
    }
    if (err instanceof ResumeParseError) {
      res.status(400).json({ error: { code: 'parse_error', message: err.message } });
      return;
    }
    logger.error('unhandled_api_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: { code: 'internal_error', message: 'An unexpected error occurred' } });
  });

  return app;
}
