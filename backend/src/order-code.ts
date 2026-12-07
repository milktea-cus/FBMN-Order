import { randomBytes } from "node:crypto";

// Twelve Crockford-style base32 characters retain the production allocator's
// 60 bits of entropy, but omit the redundant DH- prefix. No history scan,
// sequence reset or shared counter; existing codes are never rewritten.
// The database unique index is authoritative; codes are not authorization.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newOrderCode(): string {
  return Array.from(randomBytes(12), byte => alphabet.charAt(byte & 31)).join("");
}

function retryable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as {code?: unknown; meta?: {target?: unknown; modelName?: unknown; code?: unknown;
    driverAdapterError?: {cause?: {originalCode?: unknown; code?: unknown}}}};
  if (e.code === "P2034") return true; // Explicit transaction write conflict.
  const busyCodes = new Set(["SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_BUSY_TIMEOUT", "5", "261", "517", "773"]);
  const cause = e.meta?.driverAdapterError?.cause;
  // PrismaLibSQL can surface busy as P2010 (raw) or P1008 (ORM).
  // A generic socket timeout without an explicit SQLite busy code is not a retry signal.
  if ((e.code === "P2010" || e.code === "P1008") &&
      [e.meta?.code, cause?.originalCode, cause?.code].some(code => busyCodes.has(String(code)))) return true;
  if (e.code !== "P2002" || (e.meta?.modelName !== undefined && e.meta.modelName !== "Order")) return false;
  const target = e.meta?.target;
  return (Array.isArray(target) && target.length === 1 && target[0] === "code") ||
    target === "Order_code_key" || target === "orders_code_key";
}

// Reconcile uncertain commits before retrying, and allocate again in a new
// transaction only on an explicit code collision/write conflict.
export async function withOrderCode<T>(
  create: (code: string) => Promise<T>,
  replay: () => Promise<T | null>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await create(newOrderCode());
    } catch (error) {
      const committed = await replay();
      if (committed !== null) return committed;
      if (attempt >= 2 || !retryable(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}
