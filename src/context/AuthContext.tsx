import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import {
  apiRequest,
  ApiError,
  type AuthMeResponse,
  type AuthUser,
  type UserMembership,
} from '../lib/api.ts';

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: AuthUser | null;
  memberships: UserMembership[];
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  revokeAllSessions: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<AuthUser | null>(null);
  const [memberships, setMemberships] = useState<UserMembership[]>([]);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const hydrateFromBackend = useCallback(async () => {
    try {
      setAuthError(null);
      const response = await apiRequest<AuthMeResponse>('/auth/me');
      setProfile(response.data.user);
      setMemberships(response.data.memberships);
    } catch (error) {
      if (error instanceof ApiError) {
        setAuthError(error.message);
        if (error.status === 401 || error.status === 403) {
          setProfile(null);
          setMemberships([]);
        }
      } else {
        setAuthError('Unable to verify session. Please try signing in again.');
      }
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setFirebaseUser(nextUser);
      if (nextUser) {
        setLoading(true);
        await hydrateFromBackend();
        setLoading(false);
      } else {
        setProfile(null);
        setMemberships([]);
        setLoading(false);
      }
    });
    return () => unsubscribe();
  }, [hydrateFromBackend]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (error: unknown) {
      const code = (error as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        return;
      }
      setAuthError(
        error instanceof Error ? error.message : 'Google Sign-In could not be completed.'
      );
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (error: unknown) {
      setAuthError(
        error instanceof Error ? error.message : 'Email sign-in could not be completed.'
      );
    }
  }, []);

  const signOut = useCallback(async () => {
    setAuthError(null);
    await firebaseSignOut(auth);
    setProfile(null);
    setMemberships([]);
  }, []);

  const revokeAllSessions = useCallback(async () => {
    await apiRequest('/auth/revoke-sessions', { method: 'POST' });
    await firebaseSignOut(auth);
    setProfile(null);
    setMemberships([]);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        memberships,
        loading,
        authError,
        signInWithGoogle,
        signInWithEmail,
        signOut,
        refreshProfile: hydrateFromBackend,
        revokeAllSessions,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return ctx;
}
