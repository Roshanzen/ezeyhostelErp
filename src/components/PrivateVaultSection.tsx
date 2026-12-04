import React, { useRef, useState } from 'react';
import { Upload, Download, Trash2, AlertCircle, X } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  downloadSecureFile,
  type BranchRecord,
  type OrganizationRecord,
  type SecureFileRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface PrivateVaultSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  files: SecureFileRecord[];
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PrivateVaultSection({
  activeOrg,
  branches,
  files,
  effectiveRole,
  loading,
  onRefresh,
}: PrivateVaultSectionProps) {
  const [showUpload, setShowUpload] = useState(false);
  const [branchId, setBranchId] = useState('');
  const [category, setCategory] = useState<SecureFileRecord['category']>('identity_document');
  const [visibilityScope, setVisibilityScope] =
    useState<SecureFileRecord['visibilityScope']>('branch_staff');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const canUpload =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'file:upload');
  const canDelete =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'file:delete');

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg || !selectedFile) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('organizationId', activeOrg.id);
      if (branchId) formData.append('branchId', branchId);
      formData.append('category', category);
      formData.append('visibilityScope', visibilityScope);

      await apiRequest('/files', { method: 'POST', formData });
      await onRefresh();
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setShowUpload(false);
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'File upload failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownload = async (file: SecureFileRecord) => {
    setErrorMsg(null);
    try {
      await downloadSecureFile(file.id, file.originalName);
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Download failed.');
    }
  };

  const handleDelete = async (fileId: string) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/files/${fileId}`, { method: 'DELETE' });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to archive document.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Confined Private Document Vault
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Files are stored outside public directories under random UUID keys and streamed only
            after tenant, branch, and visibility verification.
          </p>
        </div>

        {canUpload && (
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setShowUpload(true);
            }}
            className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            <span>Upload Private Document</span>
          </button>
        )}
      </div>

      {errorMsg && !showUpload && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {!activeOrg ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">No organization selected</p>
            <p className="mt-1 text-sm text-slate-500">
              Select an organization to access its private document vault.
            </p>
          </div>
        ) : loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : files.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">Vault is empty</p>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              Upload identity proofs, hostel policy PDFs, or billing records (PDF, PNG, JPEG, WEBP,
              TXT, CSV up to 5 MB). Every download is recorded in the immutable audit log.
            </p>
            {canUpload && (
              <button
                type="button"
                onClick={() => setShowUpload(true)}
                className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
              >
                Upload First Document
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Document</th>
                  <th className="py-3 px-4">Category & Visibility</th>
                  <th className="py-3 px-4">Branch</th>
                  <th className="py-3 px-4 text-right">Size</th>
                  <th className="py-3 px-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {files.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6">
                      <div className="font-medium text-slate-900">{file.originalName}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        Uploaded by {file.uploaderName} ·{' '}
                        <span className="font-mono">{file.mimeType}</span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      <span>{file.category.replace(/_/g, ' ')}</span>
                      <span className="text-slate-400"> · </span>
                      <span className="font-mono text-slate-600">{file.visibilityScope}</span>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      {file.branchName || 'Organization-wide'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {formatBytes(file.sizeBytes)}
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => handleDownload(file)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => handleDelete(file.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 hover:text-rose-900 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Slide-Over */}
      {showUpload && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Upload Private Document</h3>
              <button
                type="button"
                onClick={() => setShowUpload(false)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpload} className="flex-1 overflow-y-auto p-6 space-y-5">
              {errorMsg && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  File (PDF, PNG, JPEG, WEBP, TXT, CSV — max 5 MB)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  required
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.csv"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="w-full text-sm text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Branch Scope
                </label>
                <select
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                >
                  <option value="">Organization-wide</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Document Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as SecureFileRecord['category'])}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                >
                  <option value="identity_document">Identity Document</option>
                  <option value="admission_record">Admission Record</option>
                  <option value="billing_document">Billing Document</option>
                  <option value="policy_document">Policy Document</option>
                  <option value="branch_operation">Branch Operation</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Visibility Boundary
                </label>
                <select
                  value={visibilityScope}
                  onChange={(e) =>
                    setVisibilityScope(e.target.value as SecureFileRecord['visibilityScope'])
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                >
                  <option value="org_admin">Organization Admins Only</option>
                  <option value="branch_staff">Assigned Branch Staff</option>
                  <option value="resident_private">Resident Private (Hidden from Guardians)</option>
                  <option value="guardian_billing">Guardian Authorized Billing Only</option>
                </select>
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowUpload(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !selectedFile}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {submitting ? 'Encrypting & Storing...' : 'Store Privately'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
