import type { TransactionClient } from "@/lib/db/tx";
import { query } from "@/lib/db/pool";

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|cookie|authorization|api_?key|private_?key|card_?number|cvv|ssn|p256dh|^auth$)/i;

const EMAIL_KEY_PATTERN = /email/i;

function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) {
    return "[REDACTED_EMAIL]";
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visible = local.length > 1 ? local[0] : "";
  return `${visible}***@${domain}`;
}

function redactString(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]")
    .replace(/(tandem_(?:access|refresh)=)[^;\s]+/gi, "$1[REDACTED]");
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
      } else if (EMAIL_KEY_PATTERN.test(key) && typeof entry === "string") {
        out[key] = maskEmail(entry);
      } else {
        out[key] = redactValue(entry, seen);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * Recursively redacts passwords, tokens, secrets, cookies, and PII from log payloads.
 */
export function redactSensitive(input: unknown): unknown {
  return redactValue(input, new WeakSet<object>());
}

export interface AuditLogInput {
  actorUserId?: string | null;
  action: string;
  target: string;
  ipHash: string;
  metadata?: Record<string, unknown>;
}

/**
 * Persists a scrubbed security audit event to `audit_logs` and emits a structured log line.
 */
export async function writeAuditLog(
  input: AuditLogInput,
  tx?: TransactionClient
): Promise<void> {
  const scrubbedMeta = redactSensitive(input.metadata ?? {});
  const payloadJson = JSON.stringify(scrubbedMeta);

  console.info(
    JSON.stringify({
      type: "audit",
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      target: redactString(input.target),
      ipHash: input.ipHash,
      metadata: scrubbedMeta,
    })
  );

  const sql = `
    INSERT INTO audit_logs (actor_user_id, action, target, ip_hash, metadata_json)
    VALUES ($1, $2, $3, $4, $5::jsonb)
  `;
  const params = [
    input.actorUserId ?? null,
    input.action,
    input.target,
    input.ipHash,
    payloadJson,
  ];

  if (tx) {
    await tx.query(sql, params);
    return;
  }

  try {
    await query(sql, params);
  } catch (err) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "audit_write_error",
          action: input.action,
          error: err,
        })
      )
    );
  }
}
