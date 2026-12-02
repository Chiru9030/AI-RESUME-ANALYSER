import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { StorageBackend, UserRecord } from '../db/storage.js';

export interface AuthTokenClaims {
  sub: string;
  email: string;
  role: 'USER' | 'ADMIN';
  iat: number;
  exp: number;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 401,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hashHex] = stored.split(':');
  if (!salt || !hashHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function encodeBase64Url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function issueJwt(user: Pick<UserRecord, 'id' | 'email' | 'role'>, secret: string, ttlSec = 86_400): string {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = encodeBase64Url({
    sub: user.id,
    email: user.email,
    role: user.role,
    iat: now,
    exp: now + ttlSec,
  } satisfies AuthTokenClaims);
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifyJwt(token: string, secret: string): AuthTokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('Malformed bearer token', 401);
  const [header, payload, sig] = parts as [string, string, string];
  const expectedSig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  const actualBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new AuthError('Invalid token signature', 401);
  }
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AuthTokenClaims;
  const now = Math.floor(Date.now() / 1000);
  if (!claims.sub || !claims.exp || claims.exp <= now) {
    throw new AuthError('Token expired', 401);
  }
  return claims;
}

export class AuthService {
  constructor(
    private readonly storage: StorageBackend,
    private readonly jwtSecret: string,
  ) {}

  async register(input: { email: string; password: string; fullName: string }): Promise<{
    user: Omit<UserRecord, 'passwordHash'>;
    token: string;
  }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.storage.getUserByEmail(email);
    if (existing) {
      throw new AuthError('An account with this email already exists', 409);
    }
    let created: UserRecord;
    try {
      created = await this.storage.createUser({
        id: `usr_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
        email,
        fullName: input.fullName.trim(),
        passwordHash: hashPassword(input.password),
        role: 'USER',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string })?.code;
      if (code === '23505' || /unique constraint|duplicate key/i.test(msg)) {
        throw new AuthError('An account with this email already exists', 409);
      }
      throw err;
    }
    const token = issueJwt(created, this.jwtSecret);
    const { passwordHash: _omitted, ...safeUser } = created;
    return { user: safeUser, token };
  }

  async login(input: { email: string; password: string }): Promise<{
    user: Omit<UserRecord, 'passwordHash'>;
    token: string;
  }> {
    const email = input.email.trim().toLowerCase();
    const user = await this.storage.getUserByEmail(email);
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AuthError('Invalid email or password', 401);
    }
    const token = issueJwt(user, this.jwtSecret);
    const { passwordHash: _omitted, ...safeUser } = user;
    return { user: safeUser, token };
  }

  authenticateHeader(authHeader?: string): AuthTokenClaims {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AuthError('Missing Bearer authentication token', 401);
    }
    const token = authHeader.slice(7).trim();
    if (!token) throw new AuthError('Empty Bearer token', 401);
    return verifyJwt(token, this.jwtSecret);
  }
}
