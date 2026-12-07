export type RuntimeConfig = { port: number; url: string; authToken?: string };

export function readConfig(env: NodeJS.ProcessEnv): RuntimeConfig {
  const rawPort = env.PORT ?? "8080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid PORT");
  }
  const url = env.TURSO_DATABASE_URL?.trim();
  if (!url) throw new Error("TURSO_DATABASE_URL required");
  const authToken = env.TURSO_AUTH_TOKEN?.trim();
  if (env.NODE_ENV === "production") {
    const parsed = new URL(url);
    if (parsed.protocol !== "libsql:" || !parsed.hostname || parsed.username || parsed.password || !authToken) {
      throw new Error("Production requires a libsql URL and token");
    }
  } else if (!url.startsWith("file:") || authToken) {
    throw new Error("Non-production requires a local file database without remote credentials");
  }
  return {port, url, ...(authToken ? {authToken} : {})};
}
