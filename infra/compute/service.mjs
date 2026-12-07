import { compute } from "@prisma/composer-prisma-cloud";
import { field, secretString } from "@prisma/composer/arktype";
import node from "@prisma/composer/node";
import { type } from "arktype";

export default compute({
  name: "api",
  // Composer 0.40 requires deps even for an external-DB-only service.
  deps: {},
  input: type({
    tursoUrl: field(type("string")),
    tursoToken: secretString(),
    neonAuthUrl: field(type("string")),
    authOrigin: field(type("string")),
    initialAdminGrant: secretString(),
    fcmServiceAccount: secretString(),
    webPushVapid: secretString(),
    webPushEdge: secretString(),
    packCatalog: secretString(),
  }),
  build: node({
    module: import.meta.url,
    dir: "./dist",
    entry: "runtime.mjs",
    dependencies: "external",
  }),
});
