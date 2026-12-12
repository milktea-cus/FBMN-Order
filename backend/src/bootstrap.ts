import { readConfig, readImageOrigin } from "./config";
import { loadPublicRuntime } from "./public-runtime";
import { createDb } from "./db";
import { createApi } from "./server";
import { NeonAuth, readNeonConfig } from "./neon-auth";
import { createAuthRoutes } from "./auth-routes";
import { createOtpWebhook } from "./auth-email-webhook";
import { createFcmSender, startPushWorker } from "./push-worker";
import {createWebPushSender,validPushEdgeKey} from "./web-push";
import {readConnectorConfig,prepareConnector,startControlConnector} from "./control-connector";
import {customerInviteRoutes} from "./customer-invite-routes";
import {CustomerRelay,customerRelayRoutes,readCustomerRelayConfig} from "./customer-relay";

export async function startApi(inputEnv: NodeJS.ProcessEnv) {
  const env = loadPublicRuntime(inputEnv);
  const config = readConfig(env);
  const imageOrigin = readImageOrigin(env);
  const neonConfig = readNeonConfig(env);
  const relayConfig = readCustomerRelayConfig(env);
  const relay = relayConfig ? new CustomerRelay(relayConfig) : null;
  const fcm = createFcmSender(env.FBMN_ADMIN_FCM_SERVICE_ACCOUNT, fetch, env.FBMN_ADMIN_FIREBASE_PROJECT_ID);
  if(env.NODE_ENV === "production" && !fcm) throw new Error("Firebase service credential required");
  // Legacy aliases are local fixtures only, never a production fallback.
  const edgeKey=env.FBMN_WEB_PUSH_EDGE_KEY??(env.NODE_ENV==="production"?undefined:env.TANDO_WEB_PUSH_EDGE_KEY);
  const vapid=env.FBMN_WEB_PUSH_VAPID_JWK??(env.NODE_ENV==="production"?undefined:env.TANDO_WEB_PUSH_VAPID_JWK);
  const webPush=validPushEdgeKey(edgeKey)?createWebPushSender(vapid,fetch,neonConfig?.origin):null;
  if(env.NODE_ENV==="production"&&!webPush)throw Error("Instance Web Push credentials required");
  if(!webPush&&(edgeKey||vapid)){
    console.warn("Web Push configuration unavailable; browser deliveries paused");
  }
  const otpWebhook = createOtpWebhook(neonConfig,env.RESEND_API_KEY,imageOrigin);
  // SMTP remains managed by Neon until the separately verified cutover.
  if(env.RESEND_API_KEY&&!otpWebhook)console.warn("Branded auth email webhook unavailable");
  const control = readConnectorConfig(env);
  const db = createDb(config);
  try { if(control) await prepareConnector(db,control); }
  catch(error) { await db.$disconnect(); throw error; }
  const connector = control ? startControlConnector(db,control) : null;
  const stopConnector = () => connector?.stop() ?? Promise.resolve();
  // Independent outbox lanes and budgets: neither Web Push nor Customer Relay
  // can starve Admin FCM, and an NPP never receives the Customer Firebase key.
  const nativePush = fcm ? startPushWorker(db,fcm,false,"native") : null;
  const browserPush = webPush ? startPushWorker(db,webPush.sender,true,"web") : null;
  const customerPush = relay ? startPushWorker(db,relay.sender,false,"relay") : null;
  const stopPush = () => {nativePush?.stop();browserPush?.stop();customerPush?.stop();};
  const wakePush = () => {nativePush?.wake();browserPush?.wake();customerPush?.wake();};
  const neon = neonConfig ? new NeonAuth(neonConfig) : undefined;
  const routes = neon ? createAuthRoutes(db,neon,wakePush,webPush,edgeKey,imageOrigin) : undefined;
  const relayRoutes = neon ? customerRelayRoutes(db,neon,relay) : undefined;
  const inviteRoutes = neon ? customerInviteRoutes(db,neon,control) : undefined;
  const revision=env.FBMN_BUILD_SHA??(env.NODE_ENV==="production"?undefined:env.TANDO_BUILD_SHA);
  const release=neonConfig&&revision&&/^[a-f0-9]{40}$/.test(revision)
    ?{revision,origin:neonConfig.origin,edgeKey,webPushReady:!!webPush}:undefined;
  const server = createApi(async () => { await db.$queryRaw`SELECT 1 FROM "users" LIMIT 1`; }, async(req,res,send)=>{
    if(otpWebhook&&await otpWebhook(req,res,send))return true;
    if(relayRoutes&&await relayRoutes(req,res,send))return true;
    if(inviteRoutes&&await inviteRoutes(req,res,send))return true;
    return routes?routes(req,res,send):false;
  }, release,connector?()=>connector.runNow():undefined);
  server.listen(config.port, "0.0.0.0", () => console.log("FBMN API listening"));
  server.on("error", () => {
    console.error("API listener failed");
    process.exitCode = 1;
    stopPush();
    void stopConnector().then(()=>db.$disconnect()).catch(()=>{process.exitCode=1;});
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    stopPush();
    const stopped = stopConnector();
    const deadline = setTimeout(() => process.exit(1), 10000);
    deadline.unref();
    server.close(() => {
      void stopped.then(()=>db.$disconnect()).then(() => { clearTimeout(deadline); }).catch(() => { process.exitCode = 1; });
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
