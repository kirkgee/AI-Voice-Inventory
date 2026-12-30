'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
} from 'firebase/auth';
import { auth } from '@/lib/firebaseClient';

export interface AuthSession {
  user: User | null;
  isDemoMode: boolean;
  tenantId: string;
  role: string;
}

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  session: AuthSession;
  onSwitchTenant: (tenantId: string) => void;
  onToggleDemoMode: (demo: boolean) => void;
}

export function useAuthSession(defaultTenantId: string) {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [tenantId, setTenantId] = useState(defaultTenantId);
  const [role, setRole] = useState('operator');
  const [authorizedTenants, setAuthorizedTenants] = useState<string[]>([defaultTenantId]);
  const tenantIdRef = useRef(tenantId);
  tenantIdRef.current = tenantId;

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;
      setUser(firebaseUser);
      if (firebaseUser) {
        setIsDemoMode(false);
        try {
          const tokenResult = await firebaseUser.getIdTokenResult();
          if (!active) return;
          const claims = tokenResult.claims;
          const claimTenants = Array.isArray(claims.tenants)
            ? (claims.tenants as string[])
            : [];
          if (claimTenants.length > 0) {
            setAuthorizedTenants(claimTenants);
            if (!claimTenants.includes(tenantIdRef.current)) {
              setTenantId(claimTenants[0]);
            }
          }
          if (claims.super_admin) {
            setRole('super_admin');
          } else if (claims.role) {
            setRole(String(claims.role));
          } else {
            setRole('admin');
          }
        } catch {
          if (active) setRole('operator');
        }
      }
      if (active) setAuthLoading(false);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [defaultTenantId]);

  return {
    user,
    authLoading,
    isDemoMode,
    setIsDemoMode,
    tenantId,
    setTenantId,
    role,
    authorizedTenants,
  };
}

export default function AuthModal({
  isOpen,
  onClose,
  session,
  onSwitchTenant,
  onToggleDemoMode,
}: AuthModalProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [customTenant, setCustomTenant] = useState(session.tenantId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'signin') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      }
      if (customTenant.trim()) {
        onSwitchTenant(customTenant.trim());
      }
      onClose();
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
        setError('Invalid email or password. Please verify your credentials.');
      } else if (code === 'auth/user-not-found') {
        setError('No account found with this email. Switch to "Create Account" below.');
      } else if (code === 'auth/email-already-in-use') {
        setError('An account with this email already exists. Please Sign In.');
      } else {
        setError(err?.message || 'Authentication failed. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      if (customTenant.trim()) {
        onSwitchTenant(customTenant.trim());
      }
      onClose();
    } catch (err: any) {
      if (err?.code === 'auth/unauthorized-domain') {
        const currentHost =
          typeof window !== 'undefined' ? window.location.hostname : 'ai-voice-inventory.vercel.app';
        setError(
          `Domain "${currentHost}" is not yet authorized in Firebase Console (Authentication -> Settings -> Authorized domains), or use Email/Password sign-in.`
        );
      } else {
        setError(err?.message || 'Google Sign-In failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    onClose();
  };

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.header}>
          <div>
            <h2 style={styles.title}>
              {session.user ? '🔐 Account & Workspace Access' : '🔐 Sign In to AI Voice Inventory'}
            </h2>
            <p style={styles.subtitle}>
              {session.user
                ? `Signed in as ${session.user.email}`
                : 'Authenticate to sync warehouse inventory, bins, lots, and repair orders with Cloud Firestore.'}
            </p>
          </div>
          <button type="button" style={styles.closeBtn} onClick={onClose}>
            ✕
          </button>
        </div>

        {error && <div style={styles.errorBox}>⚠️ {error}</div>}

        {session.user ? (
          <div style={styles.body}>
            <div style={styles.profileCard}>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#0f172a' }}>
                  {session.user.displayName || session.user.email}
                </div>
                <div style={{ fontSize: '0.8125rem', color: '#64748b' }}>
                  UID: <code>{session.user.uid.slice(0, 12)}...</code> • Role:{' '}
                  <strong>{session.role.toUpperCase()}</strong>
                </div>
              </div>
              <span style={styles.activeBadge}>● Authenticated</span>
            </div>

            <div>
              <label style={styles.label}>Active Tenant / Organization ID</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  value={customTenant}
                  onChange={(e) => setCustomTenant(e.target.value)}
                  style={styles.input}
                  placeholder="e.g. demo-tenant"
                />
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  onClick={() => {
                    if (customTenant.trim()) {
                      onSwitchTenant(customTenant.trim());
                      onClose();
                    }
                  }}
                >
                  Switch
                </button>
              </div>
            </div>

            <div style={styles.footerRow}>
              <button type="button" style={styles.signOutBtn} onClick={handleSignOut}>
                Sign Out
              </button>
              <button type="button" style={styles.primaryBtn} onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <div style={styles.body}>
            {/* Google Sign-In */}
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading}
              style={styles.googleBtn}
            >
              🌐 Continue with Google
            </button>

            <div style={styles.divider}>
              <span>OR EMAIL & PASSWORD</span>
            </div>

            <form onSubmit={handleEmailAuth} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={styles.label}>Email Address</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  style={styles.input}
                  disabled={loading}
                />
              </div>

              <div>
                <label style={styles.label}>Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  style={styles.input}
                  disabled={loading}
                />
              </div>

              <div>
                <label style={styles.label}>Workspace / Tenant ID</label>
                <input
                  type="text"
                  value={customTenant}
                  onChange={(e) => setCustomTenant(e.target.value)}
                  placeholder="demo-tenant"
                  style={styles.input}
                  disabled={loading}
                />
              </div>

              <button type="submit" disabled={loading} style={styles.primaryBtn}>
                {loading
                  ? 'Authenticating...'
                  : mode === 'signin'
                  ? 'Sign In to Workspace'
                  : 'Create Account & Sign In'}
              </button>
            </form>

            <div style={styles.switchModeRow}>
              <span>
                {mode === 'signin' ? "Don't have an account yet?" : 'Already have an account?'}
              </span>
              <button
                type="button"
                style={styles.linkBtn}
                onClick={() => {
                  setMode(mode === 'signin' ? 'signup' : 'signin');
                  setError(null);
                }}
              >
                {mode === 'signin' ? 'Create Account' : 'Sign In'}
              </button>
            </div>

            <div style={styles.demoBox}>
              <div>
                <strong style={{ fontSize: '0.8125rem', color: '#0f172a' }}>
                  Offline / Local Workspace Mode
                </strong>
                <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                  Explore the Storage Map, Barcode/QR Print Station, and Lot Generator immediately.
                </div>
              </div>
              <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => {
                  onToggleDemoMode(true);
                  onClose();
                }}
              >
                Continue in Local Mode
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    backdropFilter: 'blur(3px)',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    zIndex: 9999,
    overflowY: 'auto',
    padding: 'calc(16px + env(safe-area-inset-top, 0px)) 12px calc(24px + env(safe-area-inset-bottom, 0px)) 12px',
  },
  modal: {
    backgroundColor: '#ffffff',
    borderRadius: '16px',
    maxWidth: '460px',
    width: '100%',
    margin: 'auto 0',
    maxHeight: 'calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
    overflowY: 'auto',
    padding: '20px',
    boxShadow: '0 20px 40px rgba(0, 0, 0, 0.25)',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: '16px',
    paddingBottom: '12px',
    borderBottom: '1px solid #e2e8f0',
  },
  title: {
    margin: 0,
    fontSize: '1.2rem',
    fontWeight: 800,
    color: '#0f172a',
  },
  subtitle: {
    margin: '4px 0 0 0',
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  closeBtn: {
    background: 'none',
    border: 'none',
    fontSize: '1.2rem',
    color: '#94a3b8',
    cursor: 'pointer',
  },
  errorBox: {
    padding: '10px 12px',
    backgroundColor: '#fef2f2',
    border: '1px solid #fecaca',
    borderRadius: '8px',
    color: '#b91c1c',
    fontSize: '0.8125rem',
    marginBottom: '14px',
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  profileCard: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '12px',
    backgroundColor: '#f8fafc',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
  },
  activeBadge: {
    backgroundColor: '#dcfce7',
    color: '#15803d',
    padding: '4px 10px',
    borderRadius: '999px',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  googleBtn: {
    width: '100%',
    padding: '11px 16px',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    border: '1.5px solid #cbd5e1',
    borderRadius: '8px',
    fontSize: '0.9rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  divider: {
    textAlign: 'center',
    fontSize: '0.6875rem',
    fontWeight: 700,
    color: '#94a3b8',
    letterSpacing: '0.06em',
  },
  label: {
    display: 'block',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: '#334155',
    marginBottom: '4px',
    textTransform: 'uppercase',
  },
  input: {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
    boxSizing: 'border-box',
  },
  primaryBtn: {
    padding: '11px 18px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontSize: '0.9rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  secondaryBtn: {
    padding: '8px 14px',
    backgroundColor: '#f1f5f9',
    color: '#334155',
    border: '1px solid #cbd5e1',
    borderRadius: '8px',
    fontSize: '0.8125rem',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  signOutBtn: {
    padding: '10px 16px',
    backgroundColor: '#fef2f2',
    color: '#dc2626',
    border: '1px solid #fecaca',
    borderRadius: '8px',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  footerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    marginTop: '8px',
  },
  switchModeRow: {
    display: 'flex',
    justifyContent: 'center',
    gap: '6px',
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  linkBtn: {
    background: 'none',
    border: 'none',
    color: '#2563eb',
    fontWeight: 700,
    cursor: 'pointer',
    padding: 0,
  },
  demoBox: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    padding: '12px',
    backgroundColor: '#f8fafc',
    borderRadius: '10px',
    border: '1px dashed #cbd5e1',
    marginTop: '4px',
  },
};
