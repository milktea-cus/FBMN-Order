export type RuntimeConfig = { port: number; url: string; authToken?: string };

// Prisma and the runtime accept the same URL. The old name remains compatible,
// but two different targets must never be silently resolved by precedence.
export function readDatabaseUrl(env:NodeJS.ProcessEnv):string {
  const primary=env.DATABASE_URL?.trim(),legacy=env.TURSO_DATABASE_URL?.trim();
  if((primary!==undefined&&!primary)||(legacy!==undefined&&!legacy))throw Error("Empty database URL");
  if(primary&&legacy&&primary!==legacy)throw Error("Conflicting database URLs");
  const url=primary??legacy;
  if(!url)throw Error("DATABASE_URL or TURSO_DATABASE_URL required");
  return url;
}
export function readConfig(env: NodeJS.ProcessEnv): RuntimeConfig {
  const rawPort = env.PORT ?? "8080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid PORT");
  }
  const url = readDatabaseUrl(env);
  const authToken = env.TURSO_AUTH_TOKEN?.trim();
  if (env.NODE_ENV === "production") {
    const parsed = new URL(url);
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

export function parseImageOrigin(value:string|undefined):string|undefined {
  if (!value || !/^https:\/\/[a-z0-9.-]+$/.test(value) ||
      /tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(value)) return undefined;
  try {
    const url=new URL(value);
    const labels=url.hostname.split(".");
    const label=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (url.origin!==value || labels.length<2 || labels.some(v=>!label.test(v)) ||
        !/^[a-z]/.test(labels[labels.length-1]!) ||
        ["localhost","local","internal"].includes(labels[labels.length-1]!)) return undefined;
    return url.origin;
  } catch {return undefined;}
}

export function readImageOrigin(env:NodeJS.ProcessEnv):string|undefined {
  const origin=parseImageOrigin(env.FBMN_IMAGE_ORIGIN);
  if ((env.FBMN_IMAGE_ORIGIN!==undefined && !origin) ||
      (env.NODE_ENV==="production" && (!origin || origin!==env.FBMN_EXPECTED_IMAGE_ORIGIN))) {
    throw new Error("Image origin must match the verified FBMN instance");
  }
  return origin;
}
