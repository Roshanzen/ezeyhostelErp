import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { EffectiveRole } from '../shared/rbac.ts';

export const PRIVATE_VAULT_ROOT = path.resolve(process.cwd(), 'private_vault');
export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/csv',
]);

export function sanitizeOriginalFileName(rawName: string): string {
  const base = path.basename(rawName).replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
  return (base || 'document').slice(0, 140);
}

export function generateStorageKey(): string {
  return `${crypto.randomUUID()}.bin`;
}

export function resolveConfinedVaultPath(storageKey: string): string {
  if (!/^[0-9a-f-]{36}\.bin$/i.test(storageKey)) {
    throw new Error('Invalid storage key format.');
  }
  const resolved = path.resolve(PRIVATE_VAULT_ROOT, storageKey);
  if (!resolved.startsWith(PRIVATE_VAULT_ROOT + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return resolved;
}

export async function writeVaultBuffer(storageKey: string, data: Buffer): Promise<void> {
  await fs.mkdir(PRIVATE_VAULT_ROOT, { recursive: true, mode: 0o700 });
  const targetPath = resolveConfinedVaultPath(storageKey);
  await fs.writeFile(targetPath, data, { mode: 0o600 });
}

export async function readVaultBuffer(storageKey: string): Promise<Buffer> {
  const targetPath = resolveConfinedVaultPath(storageKey);
  return fs.readFile(targetPath);
}

export async function deleteVaultBuffer(storageKey: string): Promise<void> {
  try {
    const targetPath = resolveConfinedVaultPath(storageKey);
    await fs.unlink(targetPath);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw error;
    }
  }
}

export interface FileAccessInput {
  effectiveRole: EffectiveRole;
  actorUserId: string;
  actorOrganizationId: string;
  allowedBranchIds: string[] | 'all';
  file: {
    organizationId: string;
    branchId: string | null;
    uploadedByUserId: string;
    subjectUserId: string | null;
    visibilityScope: 'org_admin' | 'branch_staff' | 'resident_private' | 'guardian_billing';
  };
}

export function evaluateFileReadAccess(input: FileAccessInput): boolean {
  if (input.effectiveRole === 'platform_super_admin') {
    return true;
  }
  if (input.file.organizationId !== input.actorOrganizationId) {
    return false;
  }
  if (input.effectiveRole === 'organization_owner') {
    return true;
  }
  if (
    input.file.branchId &&
    input.allowedBranchIds !== 'all' &&
    !input.allowedBranchIds.includes(input.file.branchId)
  ) {
    return false;
  }

  switch (input.effectiveRole) {
    case 'manager':
    case 'warden':
      return input.file.visibilityScope !== 'org_admin';
    case 'kitchen_staff':
      return (
        input.file.visibilityScope === 'branch_staff' &&
        input.file.uploadedByUserId === input.actorUserId
      );
    case 'resident':
      return (
        input.file.uploadedByUserId === input.actorUserId ||
        input.file.subjectUserId === input.actorUserId
      );
    case 'guardian':
      return (
        input.file.visibilityScope === 'guardian_billing' &&
        (input.file.uploadedByUserId === input.actorUserId ||
          input.file.subjectUserId === input.actorUserId)
      );
    default:
      return false;
  }
}
