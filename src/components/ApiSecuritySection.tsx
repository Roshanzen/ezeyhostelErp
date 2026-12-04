import { useEffect, useState } from 'react';
import { Play, CheckCircle2, XCircle, AlertCircle } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type OrganizationRecord,
  type SecurityVerificationReport,
} from '../lib/api.ts';
import type { EffectiveRole } from '../shared/rbac.ts';

interface OpenApiSpec {
  openapi: string;
  info: { title: string; version: string; description: string };
  paths: Record<
    string,
    Record<
      string,
      {
        tags?: string[];
        summary?: string;
        responses?: Record<string, { description: string }>;
      }
    >
  >;
}

interface ApiSecuritySectionProps {
  activeOrg: OrganizationRecord | null;
  effectiveRole: EffectiveRole | null;
  isSuperAdmin: boolean;
  onRefreshAudit: () => Promise<void>;
}

export function ApiSecuritySection({
  activeOrg,
  effectiveRole,
  isSuperAdmin,
  onRefreshAudit,
}: ApiSecuritySectionProps) {
  const [subTab, setSubTab] = useState<'security' | 'openapi'>('security');
  const [report, setReport] = useState<SecurityVerificationReport | null>(null);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [spec, setSpec] = useState<OpenApiSpec | null>(null);
  const [loadingSpec, setLoadingSpec] = useState(false);

  const canRunSuite = isSuperAdmin || effectiveRole === 'organization_owner';

  useEffect(() => {
    let active = true;
    const loadSpec = async () => {
      setLoadingSpec(true);
      try {
        const res = await apiRequest<OpenApiSpec>('/docs/openapi.json');
        if (active) setSpec(res.data);
      } catch (error) {
        if (active) {
          setErrorMsg(error instanceof ApiError ? error.message : 'Unable to load OpenAPI spec.');
        }
      } finally {
        if (active) setLoadingSpec(false);
      }
    };
    loadSpec();
    return () => {
      active = false;
    };
  }, []);

  const handleRunSuite = async () => {
    setErrorMsg(null);
    setRunning(true);
    try {
      const res = await apiRequest<SecurityVerificationReport>('/security/verify-phase1', {
        method: 'POST',
        body: { organizationId: activeOrg?.id ?? null },
      });
      setReport(res.data);
      await onRefreshAudit();
    } catch (error) {
      setErrorMsg(
        error instanceof ApiError ? error.message : 'Unable to run Phase 1 security suite.'
      );
    } finally {
      setRunning(false);
    }
  };

  const flattenedEndpoints = spec
    ? Object.entries(spec.paths).flatMap(([routePath, methods]) =>
        Object.entries(methods).map(([method, def]) => ({
          method: method.toUpperCase(),
          path: `/api/v1${routePath}`,
          tag: def.tags?.[0] || 'General',
          summary: def.summary || '',
          codes: Object.keys(def.responses || {}).join(', '),
        }))
      )
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setSubTab('security')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'security'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Automated Security Suite
          </button>
          <button
            type="button"
            onClick={() => setSubTab('openapi')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'openapi'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            OpenAPI v1 Reference
          </button>
        </div>

        {subTab === 'security' && canRunSuite && (
          <button
            type="button"
            disabled={running}
            onClick={handleRunSuite}
            className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            <span>{running ? 'Running Verification...' : 'Run Phase 1–10 Security Suite'}</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {subTab === 'security' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Phase 1–10 Acceptance, Isolation, Financial, Property & Resident Portal Verification
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Server-executed checks verifying multi-tenant isolation, branch bounds, token
                revocation, Guardian hard blocks, vault confinement, bed & room capacity locking,
                admission lifecycle, cent-exact accounting, meal headcount privacy, manual stock
                locks, resident roll-call/leave isolation, hostel notices, maintenance orders, safe
                CSV exports, Resident horizontal isolation, and 100% OpenAPI v1.10.0 route parity.
              </p>
            </div>
            {report && (
              <div className="text-xs font-mono tabular-nums whitespace-nowrap">
                <span className={report.allPassed ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                  {report.passedChecks}/{report.totalChecks} Passed
                </span>
              </div>
            )}
          </div>

          {!report ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">
                Ready to verify Phase 1–10 security, governance, financial, property & portal controls
              </p>
              <p className="mt-1 text-sm text-slate-500 max-w-lg mx-auto">
                Execute the automated verification suite to validate cross-tenant denial,
                branch-level boundaries, Guardian isolation, bed & room resize locks, exact cent
                accounting, kitchen stock locks, notice/maintenance boundaries, CSV formula
                protection, Resident horizontal isolation, and 100% OpenAPI v1.10.0 endpoint parity.
              </p>
              {canRunSuite && (
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRunSuite}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {running ? 'Running Suite...' : 'Execute Verification Checks'}
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {report.checks.map((check) => (
                <div
                  key={check.id}
                  className="px-6 py-4 flex items-start justify-between gap-4 hover:bg-slate-50/60"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {check.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-mono">
                        <span className="font-semibold text-slate-700">{check.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{check.category}</span>
                      </div>
                      <p className="mt-0.5 text-sm font-medium text-slate-900">{check.name}</p>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">{check.detail}</p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 font-mono text-xs tabular-nums">
                    <div className={check.passed ? 'text-emerald-700 font-medium' : 'text-rose-700 font-medium'}>
                      {check.passed ? 'PASS' : 'FAIL'}
                    </div>
                    <div className="text-slate-400 mt-0.5">{check.durationMs} ms</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              {spec?.info.title || 'Ezeyhostel ERP — API v1'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {spec?.info.description || 'Versioned REST API specification.'}
            </p>
          </div>

          {loadingSpec ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-9 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Method & Endpoint</th>
                    <th className="py-3 px-4">Domain</th>
                    <th className="py-3 px-4">Summary</th>
                    <th className="py-3 px-6 text-right">Status Codes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {flattenedEndpoints.map((ep) => (
                    <tr key={`${ep.method}-${ep.path}`} className="hover:bg-slate-50/60">
                      <td className="py-3 px-6 font-mono text-xs whitespace-nowrap">
                        <span
                          className={
                            ep.method === 'GET'
                              ? 'text-teal-700 font-semibold mr-2'
                              : ep.method === 'POST'
                                ? 'text-emerald-700 font-semibold mr-2'
                                : ep.method === 'DELETE'
                                  ? 'text-rose-700 font-semibold mr-2'
                                  : 'text-amber-700 font-semibold mr-2'
                          }
                        >
                          {ep.method}
                        </span>
                        <span className="text-slate-900">{ep.path}</span>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {ep.tag}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{ep.summary}</td>
                      <td className="py-3 px-6 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {ep.codes}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
