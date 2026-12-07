import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ApiError } from "./neon-auth";

type Stage = "sign_in" | "provider_session" | "local_account";
export type AuthStep = <T>(stage: Stage, work: () => Promise<T>) => Promise<T>;
export const withoutAuthTrace: AuthStep = (_stage, work) => work();

// Keep diagnostics strictly on a fixed schema: no account IDs, IPs, email,
// password, cookies, headers, raw provider responses, or exception messages.
export async function traceAuth<T>(route: "login" | "customer_session" | "admin_session",
  client: "android" | "browser", work: (step: AuthStep) => Promise<T>): Promise<T> {
  const requestId = randomUUID(), start = performance.now();
  const stages: {stage: Stage; ms: number; ok: boolean}[] = [];
  let status = 200;
  const step: AuthStep = async (stage, action) => {
    const begin = performance.now();
    let ok = false;
    try {
      const value = await action();
      ok = true;
      return value;
    } finally {
      stages.push({stage, ms: Math.round(performance.now() - begin), ok});
    }
  };
  try { return await work(step); }
  catch (error) {
    status = error instanceof ApiError ? error.status : 503;
    throw error;
  } finally {
    console.info(JSON.stringify({event: "auth_flow", requestId, route, client, status,
      ms: Math.round(performance.now() - start), stages}));
  }
}

export function transientProvider(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === "auth_unavailable";
}

// Retry only known transient database connectivity/contention errors. Never
// retry an authorization, uniqueness, schema, or other unknown failure.
export function transientAccount(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as {code?: unknown; meta?: {code?: unknown;
    driverAdapterError?: {cause?: {originalCode?: unknown; code?: unknown}}}};
  // Match the adapter's raw-query busy representation used by order-code.ts.
  // P2010 alone also covers permanent SQL/schema errors and is not retryable.
  if (e.code === "P2010") {
    const busy = new Set(["SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT",
      "SQLITE_BUSY_TIMEOUT", "5", "261", "517", "773"]);
    const cause = e.meta?.driverAdapterError?.cause;
    return [e.meta?.code, cause?.originalCode, cause?.code].some(code =>
      (typeof code === "number" || typeof code === "string") && busy.has(String(code)));
  }
  return typeof e.code === "string" &&
    new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2034",
      "SQLITE_BUSY", "SQLITE_LOCKED"]).has(e.code);
}

// A single wall-clock budget for sign-in, live identity and account lookup.
// Prisma cannot cancel an already dispatched query/transaction here. A late
// completion may provision the verified account but cannot issue a session
// or start another retry; the subject-keyed reconciliation remains in place.
export function loginBudget(ms = 35000) {
  const deadline = performance.now() + ms;
  let expired = false;
  const timeoutError = () => {
    expired = true;
    return new ApiError(503, "login_timeout");
  };
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const remaining = deadline - performance.now();
    // Node may round fractional timer delays down. Once timeout wins, the
    // budget stays closed even if the monotonic deadline is not yet reached.
    if (expired || remaining <= 0) throw timeoutError();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeoutError()), Math.ceil(remaining));
      });
      const value = await Promise.race([timeout, Promise.resolve().then(work)]);
      if (expired || performance.now() >= deadline) throw timeoutError();
      return value;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

// At most one retry across the post-sign-in stages, not one per stage.
// Account resolution is keyed by the verified subject and already reconciles
// an uncertain transaction commit before returning or throwing.
export function loginStageRetry() {
  let used = false;
  return async <T>(work: () => Promise<T>, transient: (error: unknown) => boolean): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if (used || !transient(error)) throw error;
      used = true;
      await delay(200);
      return work();
    }
  };
}
