import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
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

export async function verifyBearerToken(token: string): Promise<AuthenticatedUser> {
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
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sign in with Google to continue.' });
    return;
  }
  try {
    req.authUser = await verifyBearerToken(token);
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Your session has expired. Please sign in again.';
    res.status(401).json({
      error: message.includes('verified Google') ? message : 'Your session has expired. Please sign in again.',
    });
  }
}

export function getRequestUserId(req: Request): string {
  if (!req.authUser?.uid) {
    throw new Error('Authenticated user missing from request context.');
  }
  return req.authUser.uid;
}
