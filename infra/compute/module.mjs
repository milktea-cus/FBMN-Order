import { appRoot } from "@prisma/composer";
import { variable } from "@prisma/composer-prisma-cloud";
import api from "./service.mjs";

// Only Compute. Existing Turso is external; no Prisma database or migration resource.
// Composer 0.40 uses provisioned platform variables, not envParam/envSecret.
export default appRoot("tando", ({ provision }) => {
  const tursoUrl = provision(variable({ name: "TURSO_DATABASE_URL" }));
  const tursoToken = provision(variable.secret({ name: "TURSO_AUTH_TOKEN" }));
  const neonAuthUrl = provision(variable({ name: "NEON_AUTH_BASE_URL" }));
  const authOrigin = provision(variable({ name: "TANDO_AUTH_ORIGIN" }));
  const initialAdminGrant = provision(variable.secret({ name: "TANDO_INITIAL_ADMIN_GRANT" }));
  const fcmServiceAccount = provision(variable.secret({ name: "TANDO_FCM_SERVICE_ACCOUNT" }));
  const webPushVapid = provision(variable.secret({ name: "TANDO_WEB_PUSH_VAPID_JWK" }));
  const webPushEdge = provision(variable.secret({ name: "TANDO_WEB_PUSH_EDGE_KEY" }));
  const packCatalog = provision(variable.secret({ name: "TANDO_PACK_CATALOG_20261205" }));
  provision(api, {
    deps: {},
    input: { tursoUrl, tursoToken, neonAuthUrl, authOrigin, initialAdminGrant, fcmServiceAccount, webPushVapid, webPushEdge, packCatalog },
  });
});
