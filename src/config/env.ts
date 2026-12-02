import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  jwtSecret: string;
  sqlitePath: string;
  databaseUrl?: string;
  postgresSsl: boolean;
  allowedOrigins: string[];
  geminiApiKey?: string;
  geminiModel: string;
  groqApiKey?: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  maxUploadBytes: number;
}

const EPHEMERAL_DEV_JWT_KEY = randomBytes(32).toString('hex');

const EnvSchema = z.object({
  NODE_ENV: z.string().trim().optional().default('development'),
  PORT: z.string().trim().optional().default('8080'),
  JWT_SECRET: z.string().trim().optional().default(''),
  SQLITE_PATH: z.string().trim().optional().default('./data/resume-analyser.db'),
  DATABASE_URL: z.string().trim().optional().default(''),
  POSTGRES_SSL: z.string().trim().optional().default('false'),
  ALLOWED_ORIGINS: z.string().trim().optional().default('http://localhost:8080,http://127.0.0.1:8080'),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODEL: z.string().trim().optional().default('gemini-3.5-flash-lite'),
  GROQ_API_KEY: z.string().trim().optional().default(''),
  RATE_LIMIT_MAX: z.string().trim().optional().default('60'),
  RATE_LIMIT_WINDOW_SEC: z.string().trim().optional().default('60'),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);
  const nodeEnv = parsed.NODE_ENV || 'development';
  const rawJwt = parsed.JWT_SECRET;
  if (nodeEnv === 'production' && rawJwt.length < 32) {
    throw new Error('JWT_SECRET (>=32 chars) must be explicitly configured when NODE_ENV=production');
  }

  const parsedPort = Number.parseInt(parsed.PORT || '8080', 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 8080;

  const allowedOrigins = (parsed.ALLOWED_ORIGINS || 'http://localhost:8080,http://127.0.0.1:8080')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '*');

  const rlMax = Math.max(5, Number.parseInt(parsed.RATE_LIMIT_MAX || '60', 10) || 60);
  const rlWinSec = Math.max(5, Number.parseInt(parsed.RATE_LIMIT_WINDOW_SEC || '60', 10) || 60);

  return {
    port,
    nodeEnv,
    jwtSecret: rawJwt.length >= 16 ? rawJwt : EPHEMERAL_DEV_JWT_KEY,
    sqlitePath: parsed.SQLITE_PATH || './data/resume-analyser.db',
    databaseUrl: parsed.DATABASE_URL || undefined,
    postgresSsl: parsed.POSTGRES_SSL === 'true',
    allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : ['http://localhost:8080'],
    geminiApiKey: parsed.GEMINI_API_KEY || undefined,
    geminiModel: parsed.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    groqApiKey: parsed.GROQ_API_KEY || undefined,
    rateLimitMax: rlMax,
    rateLimitWindowMs: rlWinSec * 1000,
    maxUploadBytes: 10 * 1024 * 1024,
  };
}
