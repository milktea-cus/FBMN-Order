import type { IncomingMessage } from "node:http";
import { ApiError } from "./neon-auth";

export async function readJsonBytes(req: IncomingMessage, maxBytes=16384): Promise<Buffer> {
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "json_required");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const raw of req) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    size += chunk.length;
    if (size > maxBytes) throw new ApiError(413, "body_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function json(req: IncomingMessage, maxBytes=16384): Promise<Record<string, unknown>> {
  const raw=await readJsonBytes(req,maxBytes);
  try {
    const value: unknown = JSON.parse(raw.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new ApiError(400, "invalid_json"); }
}
export function keys(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some(k => !allowed.includes(k))) throw new ApiError(400, "unknown_field");
}
export function field(body: Record<string, unknown>, key: string, max: number, min = 1, trim = true): string {
  const raw = body[key];
  if (typeof raw !== "string") throw new ApiError(400, "invalid_field");
  const value = trim ? raw.trim() : raw;
  if (value.length < min || value.length > max) throw new ApiError(400, "invalid_field");
  return value;
}
export function optionalField(body: Record<string, unknown>, key: string, max: number) {
  if (body[key] === undefined) return undefined;
  if (body[key] === null) return null;
  return field(body, key, max, 0) || null;
}
