import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase.ts';
import { api, setAuthTokenProvider, setQuotaListener } from '../api.ts';
import type { QuotaStatus } from '../shared/models.ts';

export interface GuestUserInfo {
  uid: string;
  email: string;
  displayName: string;
}

interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  isGuest: boolean;
  guestUser: GuestUserInfo | null;
  signingIn: boolean;
  enteringGuest: boolean;
  authError: string;
  quota: QuotaStatus | null;
  signInWithGoogle: () => Promise<void>;
  continueAsGuest: () => Promise<void>;
  signOutUser: () => Promise<void>;
  syncQuota: (next: QuotaStatus | undefined | null) => void;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function friendlyAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/popup-closed-by-user') {
    return 'Sign-in popup was closed before completing. Please try again.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Popup was blocked by your browser. Please allow popups for this site and try again.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return '';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while signing in. Please check your connection and retry.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `Sign-in is not yet enabled on "${host}". Add it under Firebase Console → Authentication → Settings → Authorized domains, then try again.`;
  }
  return err instanceof Error ? err.message : 'Google sign-in failed. Please try again.';
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [guestUser, setGuestUser] = useState<GuestUserInfo | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [enteringGuest, setEnteringGuest] = useState(false);
  const [authError, setAuthError] = useState('');
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const lastMirroredKeyRef = useRef<string>('');
  // Guest session token lives strictly in memory — never persisted to localStorage/sessionStorage.
  const guestTokenRef = useRef<string | null>(null);

  const isGuest = !user && Boolean(guestUser);

  // Provide active Bearer token (Firebase ID token for Google users, signed guest token for guests)
  useEffect(() => {
    setAuthTokenProvider(async () => {
      const current = auth.currentUser;
      if (current) {
        return current.getIdToken();
      }
      return guestTokenRef.current;
    });
    return () => setAuthTokenProvider(null);
  }, []);

  const upsertUserProfile = useCallback(async (firebaseUser: User) => {
    const email = (firebaseUser.email || '').trim().slice(0, 254);
    if (!email || !firebaseUser.emailVerified) return;
    const displayName = (firebaseUser.displayName || '').trim().slice(0, 120);
    const photoURL = (firebaseUser.photoURL || '').trim().slice(0, 500);
    const profilePath = `users/${firebaseUser.uid}`;
    const ref = doc(db, 'users', firebaseUser.uid);

    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          uid: firebaseUser.uid,
          email,
          displayName,
          photoURL,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lastSignInAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          displayName,
          photoURL,
          updatedAt: serverTimestamp(),
          lastSignInAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, profilePath);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        // Keep active guest session intact if the user explicitly started one
        if (!guestTokenRef.current) {
          setQuota(null);
          lastMirroredKeyRef.current = '';
        }
        return;
      }
      // Signing in with Google automatically upgrades & clears any guest session
      guestTokenRef.current = null;
      setGuestUser(null);
      if (!firebaseUser.emailVerified) {
        setAuthError('Please sign in with a verified Google account.');
        return;
      }
      // Best-effort profile sync; log structured errors without blocking app load
      upsertUserProfile(firebaseUser).catch(() => {
        // Error already logged cleanly by handleFirestoreError
      });
    });
    return () => unsubscribe();
  }, [upsertUserProfile]);

  const syncQuota = useCallback((next: QuotaStatus | undefined | null) => {
    if (!next) return;
    setQuota(next);
    // Guests never write to Firestore; their quota is enforced purely on the server.
    const current = auth.currentUser;
    if (!current || !current.emailVerified || next.is_guest) return;

    const mirrorKey = `${current.uid}:${next.date_key}:${next.used}:${next.limit}:${next.remaining}`;
    if (lastMirroredKeyRef.current === mirrorKey) return;
    lastMirroredKeyRef.current = mirrorKey;

    const usagePath = `users/${current.uid}/dailyUsage/${next.date_key}`;
    const usageRef = doc(db, 'users', current.uid, 'dailyUsage', next.date_key);
    setDoc(usageRef, {
      userId: current.uid,
      dateKey: next.date_key,
      used: next.used,
      limit: next.limit,
      remaining: next.remaining,
      resetAt: next.reset_at,
      updatedAt: serverTimestamp(),
    }).catch((error) => {
      lastMirroredKeyRef.current = '';
      try {
        handleFirestoreError(error, OperationType.WRITE, usagePath);
      } catch {
        // Non-blocking mirror sync — server enforces authoritative quota
      }
    });
  }, []);

  // Automatically sync quota whenever any API response includes a fresh quota payload
  useEffect(() => {
    setQuotaListener((next) => syncQuota(next));
    return () => setQuotaListener(null);
  }, [syncQuota]);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = friendlyAuthError(err);
      if (msg) setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  }, []);

  const continueAsGuest = useCallback(async () => {
    setEnteringGuest(true);
    setAuthError('');
    try {
      const session = await api.createGuestSession();
      guestTokenRef.current = session.token;
      setGuestUser({
        uid: session.user.uid,
        email: session.user.email,
        displayName: session.user.name || 'Guest',
      });
      setQuota(session.quota);
      lastMirroredKeyRef.current = '';
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not start guest session. Please try again.');
    } finally {
      setEnteringGuest(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError('');
    if (!auth.currentUser) {
      guestTokenRef.current = null;
      setGuestUser(null);
      setQuota(null);
      lastMirroredKeyRef.current = '';
      return;
    }
    try {
      await signOut(auth);
      guestTokenRef.current = null;
      setGuestUser(null);
      setQuota(null);
      lastMirroredKeyRef.current = '';
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      authReady,
      user,
      isGuest,
      guestUser,
      signingIn,
      enteringGuest,
      authError,
      quota,
      signInWithGoogle,
      continueAsGuest,
      signOutUser,
      syncQuota,
      clearAuthError: () => setAuthError(''),
    }),
    [
      authReady,
      user,
      isGuest,
      guestUser,
      signingIn,
      enteringGuest,
      authError,
      quota,
      signInWithGoogle,
      continueAsGuest,
      signOutUser,
      syncQuota,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside FirebaseProvider');
  }
  return ctx;
}
