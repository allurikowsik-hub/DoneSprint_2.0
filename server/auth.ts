import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { registerGuestIpHash } from './quota.js';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  isGuest?: boolean;
  ipHash?: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

interface FirebaseAppletConfig {
  projectId?: string;
}

const GUEST_TOKEN_PREFIX = 'dsg1';
const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const GUEST_SIGNING_SECRET =
  process.env.GUEST_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

interface GuestTokenPayload {
  uid: string;
  ipHash: string;
  exp: number;
  role: 'guest';
}

let cachedApp: App | null = null;

function readProjectId(): string {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) return envProjectId;

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const config = JSON.parse(raw) as FirebaseAppletConfig;
    if (config.projectId && typeof config.projectId === 'string') {
      return config.projectId;
    }
  }
  throw new Error(
    'Missing Firebase project ID. Set FIREBASE_PROJECT_ID or VITE_FIREBASE_PROJECT_ID in your server environment.'
  );
}

function getAdminApp(): App {
  if (cachedApp) return cachedApp;
  const projectId = readProjectId();
  // Initialize with projectId ONLY — verifyIdToken() requires zero IAM permissions.
  // Never call server-side Firestore or Auth user-management/revocation APIs here.
  cachedApp = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return cachedApp;
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.header('authorization') || req.header('Authorization');
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) return null;
  return match[1].trim();
}

export function hashClientIp(ip: string): string {
  const normalized = (ip || 'unknown').trim().toLowerCase();
  return crypto
    .createHmac('sha256', GUEST_SIGNING_SECRET)
    .update(normalized)
    .digest('hex')
    .slice(0, 24);
}

function signGuestPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', GUEST_SIGNING_SECRET)
    .update(`${GUEST_TOKEN_PREFIX}.${encodedPayload}`)
    .digest('base64url');
}

export function isGuestUserId(uid: string): boolean {
  return typeof uid === 'string' && uid.startsWith('guest_');
}

export function issueGuestToken(clientIp: string): {
  token: string;
  user: AuthenticatedUser;
  expiresAt: string;
} {
  const uid = `guest_${crypto.randomBytes(12).toString('hex')}`;
  const ipHash = hashClientIp(clientIp);
  const exp = Date.now() + GUEST_SESSION_TTL_MS;
  const payload: GuestTokenPayload = { uid, ipHash, exp, role: 'guest' };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = signGuestPayload(encodedPayload);
  return {
    token: `${GUEST_TOKEN_PREFIX}.${encodedPayload}.${signature}`,
    user: {
      uid,
      email: 'guest@donesprint.local',
      emailVerified: false,
      name: 'Guest',
      isGuest: true,
      ipHash,
    },
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyGuestToken(token: string): AuthenticatedUser {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== GUEST_TOKEN_PREFIX) {
    throw new Error('Invalid guest session token.');
  }
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    throw new Error('Invalid guest session token.');
  }
  const expectedSig = signGuestPayload(encodedPayload);
  const providedBuf = Buffer.from(providedSig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new Error('Invalid guest session signature.');
  }
  let payload: GuestTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as GuestTokenPayload;
  } catch {
    throw new Error('Malformed guest session token.');
  }
  if (
    !payload ||
    payload.role !== 'guest' ||
    typeof payload.uid !== 'string' ||
    !/^guest_[a-f0-9]{24}$/.test(payload.uid) ||
    typeof payload.ipHash !== 'string' ||
    !/^[a-f0-9]{24}$/.test(payload.ipHash) ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp)
  ) {
    throw new Error('Invalid guest session payload.');
  }
  if (Date.now() >= payload.exp) {
    throw new Error('Your guest session has expired. Start a new guest session or sign in with Google.');
  }
  return {
    uid: payload.uid,
    email: 'guest@donesprint.local',
    emailVerified: false,
    name: 'Guest',
    isGuest: true,
    ipHash: payload.ipHash,
  };
}

export async function verifyBearerToken(token: string): Promise<AuthenticatedUser> {
  if (token.startsWith(`${GUEST_TOKEN_PREFIX}.`)) {
    return verifyGuestToken(token);
  }
  const adminApp = getAdminApp();
  const decoded = await getAuth(adminApp).verifyIdToken(token);
  if (!decoded.uid) {
    throw new Error('Invalid authentication token: missing user identifier.');
  }
  if (decoded.email_verified !== true) {
    throw new Error('Please sign in with a verified Google account.');
  }
  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : `${decoded.uid}@users.local`,
    emailVerified: true,
    name: typeof decoded.name === 'string' ? decoded.name : '',
    isGuest: false,
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sign in with Google or start a guest session to continue.' });
    return;
  }
  try {
    req.authUser = await verifyBearerToken(token);
    if (req.authUser.isGuest && req.authUser.ipHash) {
      registerGuestIpHash(req.authUser.uid, req.authUser.ipHash);
    }
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Your session has expired. Please sign in again.';
    res.status(401).json({
      error:
        message.includes('verified Google') || message.includes('guest session')
          ? message
          : 'Your session has expired. Please sign in again.',
    });
  }
}

export function getRequestUserId(req: Request): string {
  if (!req.authUser?.uid) {
    throw new Error('Authenticated user missing from request context.');
  }
  return req.authUser.uid;
}
