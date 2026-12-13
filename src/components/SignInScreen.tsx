import { useState, type FormEvent } from 'react';
import { ShieldCheck, Building2, LockKeyhole, FileLock2, AlertCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export function SignInScreen() {
  const { signInWithGoogle, signInWithEmail, authError, firebaseUser, signOut } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setSubmitting(true);
    try {
      await signInWithEmail(email, password);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Institutional Overview Column */}
      <div className="flex-1 bg-slate-900 text-slate-100 p-8 lg:p-16 flex flex-col justify-between">
        <div className="max-w-xl">
          <p className="text-sm font-medium tracking-wide text-teal-400">
            Ezeyhostel ERP · Unified Web &amp; Mobile Platform
          </p>
          <h1 className="mt-4 text-3xl lg:text-4xl font-semibold tracking-tight text-white leading-tight">
            Multi-tenant hostel operations built on strict isolation and auditability.
          </h1>
          <p className="mt-5 text-base text-slate-300 leading-relaxed">
            Centralized governance for hostel organizations, branch hierarchies, seven-role access
            control, private document custody, and immutable security logging.
          </p>

          <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 gap-8 border-t border-slate-800 pt-10">
            <div>
              <div className="flex items-center gap-2.5 text-white font-medium text-sm">
                <Building2 className="w-4 h-4 text-teal-400 shrink-0" />
                <span>Organization &amp; Branch Scope</span>
              </div>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Every business entity resolves server-side against verified organization and branch
                memberships.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2.5 text-white font-medium text-sm">
                <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
                <span>Seven-Role RBAC Matrix</span>
              </div>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Granular permissions across Super Admin, Owner, Manager, Warden, Kitchen, Resident,
                and restricted Guardian access.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2.5 text-white font-medium text-sm">
                <FileLock2 className="w-4 h-4 text-teal-400 shrink-0" />
                <span>Confined Document Vault</span>
              </div>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Identity and operational documents remain outside public web directories with
                authenticated streaming downloads.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2.5 text-white font-medium text-sm">
                <LockKeyhole className="w-4 h-4 text-teal-400 shrink-0" />
                <span>Immutable Audit Trail</span>
              </div>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">
                Every role grant, revocation, download, and denied cross-tenant request is recorded
                permanently.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 pt-6 border-t border-slate-800 text-xs text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>Ezeyhostel Management ERP</span>
          <span aria-hidden="true">·</span>
          <span>API v1</span>
          <span aria-hidden="true">·</span>
          <span>Shared PostgreSQL &amp; Firebase Auth</span>
        </div>
      </div>

      {/* Right Authentication Column */}
      <div className="w-full lg:w-[480px] xl:w-[520px] bg-white border-t lg:border-t-0 lg:border-l border-slate-200 p-8 lg:p-14 flex flex-col justify-center">
        <div className="w-full max-w-sm mx-auto">
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
            Sign in to workspace
          </h2>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Authenticate with your authorized Google account via Firebase. Sessions are verified
            server-side against PostgreSQL memberships.
          </p>

          {authError && (
            <div className="mt-6 p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-start gap-3">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-medium">Authentication blocked</p>
                <p className="mt-1 text-rose-700">{authError}</p>
              </div>
            </div>
          )}

          <div className="mt-8 space-y-3">
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              className="w-full h-11 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              <span>Continue with Google</span>
            </button>

            {firebaseUser && (
              <button
                type="button"
                onClick={() => void signOut()}
                className="w-full h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors cursor-pointer"
              >
                Switch Google Account
              </button>
            )}
          </div>

          <div className="my-6 flex items-center gap-3 text-xs text-slate-400">
            <div className="h-px flex-1 bg-slate-200" />
            <span>OR EMAIL &amp; PASSWORD</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            <input
              id="erp-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email address"
              className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700"
            />
            <input
              id="erp-password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-700"
            />
            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 px-4 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Signing in...' : 'Sign In with Email'}
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-slate-200 space-y-2 text-xs text-slate-500">
            <p className="font-medium text-slate-700">Access governance notice</p>
            <p className="leading-relaxed">
              The first account to initialize an empty platform receives Platform Super Admin
              bootstrap authority. Subsequent accounts start with zero tenant visibility until an
              administrator grants organization and branch scope.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
