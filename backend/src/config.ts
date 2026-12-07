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
    // Runtime values and an independently provisioned expected target must
    // match exactly. No inherited target or local fallback is allowed.
    const instanceId = env.FBMN_INSTANCE_ID;
    const expected = env.FBMN_EXPECTED_TURSO_URL;
    if (env.FBMN_PRODUCTION_ENABLED !== "true" || !instanceId ||
        !/^[a-z][a-z0-9-]{1,62}$/.test(instanceId) ||
        expected !== url || parsed.protocol !== "libsql:" ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.turso\.io$/.test(parsed.hostname) ||
        parsed.username || parsed.password || parsed.port || parsed.pathname ||
        parsed.search || parsed.hash || url !== "libsql://" + parsed.hostname ||
        /(?:tando|tan-do)/i.test(parsed.hostname) || !authToken) {
      throw new Error("Production requires an explicitly enabled instance and exact trusted Turso target");
    }
  } else if (!url.startsWith("file:") || authToken) {
    throw new Error("Non-production requires a local file database without remote credentials");
  }
  return {port, url, ...(authToken ? {authToken} : {})};
}
