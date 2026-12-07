import { PrismaClient } from "@prisma/client";
import { PrismaLibSQL } from "@prisma/adapter-libsql";
import type { RuntimeConfig } from "./config";

export function createDb(config: RuntimeConfig) {
  const adapter = new PrismaLibSQL({
    url: config.url,
    ...(config.authToken ? {authToken: config.authToken} : {}),
  });
  return new PrismaClient({adapter});
}
