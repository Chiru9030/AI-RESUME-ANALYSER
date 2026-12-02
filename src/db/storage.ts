import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { Pool } from 'pg';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export interface AnalysisResultPayload {
  atsScore: number;
  keywordMatchRate: number;
  quantificationScore: number;
  sectionScore: number;
  matchedSkills: string[];
  missingSkills: string[];
  strengths: string[];
  recommendations: string[];
  summary: string;
  jobFit: string;
  provider: string;
  source: 'ai' | 'deterministic';
}

export interface AnalysisRecord {
  id: string;
  userId: string;
  fileName: string;
  resumeCharCount: number;
  jobDescriptionPreview: string;
  atsScore: number;
  result: AnalysisResultPayload;
  createdAt: string;
}

export interface StorageBackend {
  migrate(): Promise<void>;
  ping(): Promise<void>;
  close(): Promise<void>;
  createUser(user: Omit<UserRecord, 'createdAt'>): Promise<UserRecord>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  getUserById(id: string): Promise<UserRecord | null>;
  saveAnalysis(record: Omit<AnalysisRecord, 'createdAt'>): Promise<AnalysisRecord>;
  listAnalysesByUser(userId: string, limit?: number): Promise<AnalysisRecord[]>;
  getAnalysisById(id: string, userId: string): Promise<AnalysisRecord | null>;
  deleteAnalysis(id: string, userId: string): Promise<boolean>;
}

export class SqliteBackend implements StorageBackend {
  private readonly db: DatabaseSyncType;

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  }

  async migrate(): Promise<void> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analyses (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        resume_char_count INTEGER NOT NULL,
        job_description_preview TEXT NOT NULL,
        ats_score INTEGER NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_analyses_user_created ON analyses(user_id, created_at DESC);
    `);
  }

  async ping(): Promise<void> {
    this.db.prepare('SELECT 1 AS ok').get();
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async createUser(user: Omit<UserRecord, 'createdAt'>): Promise<UserRecord> {
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO users (id, email, full_name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, user.email.toLowerCase(), user.fullName, user.passwordHash, user.role, now);
    return { ...user, email: user.email.toLowerCase(), createdAt: now };
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.mapUser(row) : null;
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapUser(row) : null;
  }

  async saveAnalysis(record: Omit<AnalysisRecord, 'createdAt'>): Promise<AnalysisRecord> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO analyses (id, user_id, file_name, resume_char_count, job_description_preview, ats_score, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.userId,
        record.fileName,
        record.resumeCharCount,
        record.jobDescriptionPreview,
        record.atsScore,
        JSON.stringify(record.result),
        now,
      );
    return { ...record, createdAt: now };
  }

  async listAnalysesByUser(userId: string, limit = 25): Promise<AnalysisRecord[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM analyses WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, safeLimit) as Record<string, unknown>[];
    return rows.map((r) => this.mapAnalysis(r));
  }

  async getAnalysisById(id: string, userId: string): Promise<AnalysisRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM analyses WHERE id = ? AND user_id = ?')
      .get(id, userId) as Record<string, unknown> | undefined;
    return row ? this.mapAnalysis(row) : null;
  }

  async deleteAnalysis(id: string, userId: string): Promise<boolean> {
    const info = this.db.prepare('DELETE FROM analyses WHERE id = ? AND user_id = ?').run(id, userId);
    return Number(info.changes) > 0;
  }

  private mapUser(row: Record<string, unknown>): UserRecord {
    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.full_name),
      passwordHash: String(row.password_hash),
      role: row.role === 'ADMIN' ? 'ADMIN' : 'USER',
      createdAt: String(row.created_at),
    };
  }

  private mapAnalysis(row: Record<string, unknown>): AnalysisRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      fileName: String(row.file_name),
      resumeCharCount: Number(row.resume_char_count),
      jobDescriptionPreview: String(row.job_description_preview),
      atsScore: Number(row.ats_score),
      result: JSON.parse(String(row.result_json)) as AnalysisResultPayload,
      createdAt: String(row.created_at),
    };
  }
}

export class PostgresBackend implements StorageBackend {
  private readonly pool: Pool;

  constructor(connectionString: string, ssl = false) {
    this.pool = new Pool({
      connectionString,
      max: 10,
      ssl: ssl ? { rejectUnauthorized: true } : undefined,
    });
  }

  async migrate(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS analyses (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        resume_char_count INTEGER NOT NULL,
        job_description_preview TEXT NOT NULL,
        ats_score INTEGER NOT NULL,
        result_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_analyses_user_created ON analyses(user_id, created_at DESC);
    `);
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async createUser(user: Omit<UserRecord, 'createdAt'>): Promise<UserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [user.id, user.email.toLowerCase(), user.fullName, user.passwordHash, user.role],
    );
    return this.mapUser(res.rows[0]!);
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    return res.rows[0] ? this.mapUser(res.rows[0]) : null;
  }

  async getUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return res.rows[0] ? this.mapUser(res.rows[0]) : null;
  }

  async saveAnalysis(record: Omit<AnalysisRecord, 'createdAt'>): Promise<AnalysisRecord> {
    const res = await this.pool.query(
      `INSERT INTO analyses (id, user_id, file_name, resume_char_count, job_description_preview, ats_score, result_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING *`,
      [
        record.id,
        record.userId,
        record.fileName,
        record.resumeCharCount,
        record.jobDescriptionPreview,
        record.atsScore,
        JSON.stringify(record.result),
      ],
    );
    return this.mapAnalysis(res.rows[0]!);
  }

  async listAnalysesByUser(userId: string, limit = 25): Promise<AnalysisRecord[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const res = await this.pool.query(
      'SELECT * FROM analyses WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, safeLimit],
    );
    return res.rows.map((r) => this.mapAnalysis(r));
  }

  async getAnalysisById(id: string, userId: string): Promise<AnalysisRecord | null> {
    const res = await this.pool.query('SELECT * FROM analyses WHERE id = $1 AND user_id = $2', [id, userId]);
    return res.rows[0] ? this.mapAnalysis(res.rows[0]) : null;
  }

  async deleteAnalysis(id: string, userId: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM analyses WHERE id = $1 AND user_id = $2', [id, userId]);
    return (res.rowCount ?? 0) > 0;
  }

  private mapUser(row: Record<string, unknown>): UserRecord {
    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.full_name),
      passwordHash: String(row.password_hash),
      role: row.role === 'ADMIN' ? 'ADMIN' : 'USER',
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  private mapAnalysis(row: Record<string, unknown>): AnalysisRecord {
    const rawResult = row.result_json;
    const result = (typeof rawResult === 'string' ? JSON.parse(rawResult) : rawResult) as AnalysisResultPayload;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      fileName: String(row.file_name),
      resumeCharCount: Number(row.resume_char_count),
      jobDescriptionPreview: String(row.job_description_preview),
      atsScore: Number(row.ats_score),
      result,
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }
}
