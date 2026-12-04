import type { Request } from 'express';
import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';

export interface AuditEventInput {
  organizationId?: string | null;
  branchId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome?: 'allowed' | 'denied' | 'error';
  metadata?: Record<string, unknown>;
  req?: Request;
}

export function extractRequestMeta(req?: Request): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  if (!req) {
    return { ipAddress: null, userAgent: null };
  }
  const forwarded = req.headers['x-forwarded-for'];
  const ipRaw = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]?.trim()
      : req.socket?.remoteAddress || null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent'].slice(0, 240)
      : null;
  return {
    ipAddress: ipRaw ? ipRaw.slice(0, 64) : null,
    userAgent,
  };
}

export async function recordAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    const { ipAddress, userAgent } = extractRequestMeta(input.req);
    await db.insert(auditLogs).values({
      organizationId: input.organizationId ?? null,
      branchId: input.branchId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorEmail: input.actorEmail ?? null,
      actorRole: input.actorRole,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      outcome: input.outcome ?? 'allowed',
      ipAddress,
      userAgent,
      metadata: input.metadata ?? {},
    });
  } catch (error) {
    console.error('Audit log write failed:', error);
  }
}
