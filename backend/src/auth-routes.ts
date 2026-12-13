import type { IncomingMessage, ServerResponse } from "node:http";
import type { PrismaClient } from "@prisma/client";
import { orderingRoutes } from "./ordering-routes";
import { catalogRoutes, verifyImages } from "./catalog-routes";
import { homeRoutes } from "./home-routes";
import { adminOrderRoutes } from "./admin-order-routes";
import { notificationRoutes } from "./notification-routes";
import {webPushRoutes,type WebPushConfig} from "./web-push";
import { crmRoutes } from "./crm-routes";
import { contactRoutes } from "./contact-routes";
import { nppBrandingRoutes } from "./npp-branding-routes";
import { manualCustomerRoutes } from "./manual-customer-routes";
import { zaloField, zaloNumbers, saveZalo } from "./customer-contacts";
import { json, keys, field, optionalField } from "./request-fields";
import { accountFor, authenticatedAccount, publicAccount } from "./accounts";
import { assertCurrentAdmin, assertNppRunning, requireOwner, ownerEmailReserved } from "./admin-access";
import { claimControlOwner } from "./control-commands";
import { staffRoutes } from "./staff-routes";
import { publicSessionAccount } from "./price-access";
import { loginBudget, loginStageRetry, traceAuth, transientAccount, transientProvider } from "./auth-diagnostics";
import { ApiError, NeonAuth, checkOrigin, clearClientSession, native, sessionToken, setClientSession } from "./neon-auth";

type Send = (res: ServerResponse, status: number, data: Record<string, unknown>) => void;
function email(body: Record<string, unknown>) {
  const value = field(body, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new ApiError(400, "invalid_email");
  return value;
}
function otp(body: Record<string, unknown>) {
  const value = field(body, "otp", 6, 6);
  if (!/^\d{6}$/.test(value)) throw new ApiError(400, "invalid_otp");
  return value;
}
function password(body: Record<string, unknown>, min = 8) {
  return field(body, "password", 128, min, false);
}
const authPaths = new Set(["signup", "staff-signup", "login", "admin-login", "verify-email", "resend-verification", "forgot-password", "reset-password", "logout"]);
const addressSelect = {id: true, label: true, recipient: true, phone: true, address: true, isDefault: true} as const;
const profileSelect = {id: true, code: true, name: true, storeName: true, phone: true} as const;
function addressFields(body: Record<string, unknown>) {
  keys(body, ["label", "recipient", "phone", "address", "latitude", "longitude"]);
  return {label: field(body, "label", 80), recipient: field(body, "recipient", 120),
    phone: field(body, "phone", 32), address: field(body, "address", 500)};
}

function coordinates(body: Record<string, unknown>) {
  const {latitude, longitude} = body;
  if (latitude === undefined && longitude === undefined) return undefined;
  if (latitude === null && longitude === null) return null;
  if (typeof latitude !== "number" || typeof longitude !== "number" ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180)
    throw new ApiError(400, "invalid_coordinates");
  return {latitude, longitude};
}

export function createAuthRoutes(db: PrismaClient, neon: NeonAuth, wakePush:()=>void=()=>{},webPush:WebPushConfig|null=null,webPushEdgeKey?:string,imageOrigin?:string) {
  const verify=(keys:(string|null|undefined)[])=>verifyImages(keys,imageOrigin);
  const home = homeRoutes(db, neon, {verify});
  const catalog = catalogRoutes(db, neon, home.invalidate, verify);
  const ordering = orderingRoutes(db, neon, wakePush);
  const adminOrders = adminOrderRoutes(db, neon, wakePush);
  const notifications = notificationRoutes(db, neon);
  const browserPush=webPushRoutes(db,neon,webPush,webPushEdgeKey);
  const crm = crmRoutes(db, neon);
  const manualCustomers = manualCustomerRoutes(db, neon);
  const contact = contactRoutes(db, neon);
  const branding = nppBrandingRoutes(db, neon, verify);
  const staff = staffRoutes(db,neon);
  return async (req: IncomingMessage, res: ServerResponse, send: Send): Promise<boolean> => {
    const route = req.url?.split("?")[0] ?? "";
    // Keep provider recovery/logout and owner-authorized staff revocation available during pause; business APIs are gated.
    const staffRevocation=req.method==="POST"&&/^\/api\/v1\/admin\/staff\/[A-Za-z0-9_-]{1,100}\/lock$/.test(route);
    if(!staffRevocation&&route.startsWith("/api/v1/")&&!["/api/v1/auth/admin-login","/api/v1/admin/session","/api/v1/admin/staff","/api/v1/auth/logout","/api/v1/auth/forgot-password","/api/v1/auth/reset-password","/api/v1/auth/resend-verification","/api/v1/auth/verify-email"].includes(route))
      await assertNppRunning(db);
    if (await staff(req,res,send)) return true;
    if (await home.route(req,res,send)) return true;
    if (await branding(req,res,send)) return true;
    if (route === "/api/v1/admin/settings/contact" || route === "/api/v1/me/contact") return contact(req,res,send);
    if (route.startsWith("/api/v1/admin/customers/") && await manualCustomers(req,res,send)) return true;
    if (route.startsWith("/api/v1/admin/customers/") || route.startsWith("/api/v1/admin/reports/")) return crm(req,res,send);
    if (route === "/api/v1/admin/orders" || route.startsWith("/api/v1/admin/orders/")) return adminOrders(req,res,send);
    if (route.startsWith("/api/v1/me/web-push/")) return browserPush(req,res,send);
    if (route.startsWith("/api/v1/me/notifications") || route.startsWith("/api/v1/me/devices/")) return notifications(req,res,send);
    if (route.startsWith("/api/v1/catalog/") || route.startsWith("/api/v1/admin/catalog/"))
      return catalog(req,res,send);
    if (route === "/api/v1/me/cart" || route.startsWith("/api/v1/me/cart/") ||
        route === "/api/v1/me/orders" || route.startsWith("/api/v1/me/orders/"))
      return ordering(req,res,send);
    const auth = route.startsWith("/api/v1/auth/") ? route.slice("/api/v1/auth/".length) : "";
    const addressId = /^\/api\/v1\/me\/addresses\/([A-Za-z0-9_-]{1,100})$/.exec(route)?.[1];
    const isMe = ["/api/v1/me", "/api/v1/me/profile", "/api/v1/me/addresses", "/api/v1/me/invoice", "/api/v1/me/address-locations"].includes(route) || !!addressId;
    const imageUpload = route === "/api/v1/admin/image-upload-session";
    const isAdmin = route === "/api/v1/admin/session" || imageUpload;
    if (!authPaths.has(auth) && !isMe && !isAdmin) return false;
    checkOrigin(req, neon.config.origin);
    const method = req.method ?? "";
    const allowed = authPaths.has(auth) ? ["POST"] : addressId ? ["PUT", "DELETE"] :
      route === "/api/v1/me/profile" ? ["GET", "PATCH"] :
      route === "/api/v1/me/invoice" ? ["GET", "PUT"] :
      route === "/api/v1/me/addresses" ? ["GET", "POST"] : ["GET"];
    if (!allowed.includes(method)) {
      res.setHeader("Allow", allowed.join(", "));
      throw new ApiError(405, "method_not_allowed");
    }
    if (authPaths.has(auth)) {
      const body = await json(req);
      switch (auth) {
        case "signup":
          keys(body, ["email", "password", "name"]);
          await neon.action("/sign-up/email", {email: email(body), password: password(body), name: field(body, "name", 120)});
          break;
        case "staff-signup": {
          keys(body, ["email", "password", "name"]);
          if(!native(req))throw new ApiError(403,"forbidden");
          const address=email(body);
          if(await ownerEmailReserved(db,address))throw new ApiError(403,"account_unavailable");
          const invite=await db.staffInvitation.findUnique({where:{email:address}});
          if(!invite||invite.revoked||invite.expiresAt.getTime()<=Date.now())throw new ApiError(403,"account_unavailable");
          await requireOwner(db,invite.invitedBy);
          // Only create a provider identity; the verified sign-in still consumes the invite.
          await neon.action("/sign-up/email",{email:address,password:password(body),name:field(body,"name",120)});
          break;
        }
        case "admin-login":
        case "login": {
          keys(body, ["email", "password"]);
          const adminLogin=auth==="admin-login";
          if(adminLogin&&!native(req))throw new ApiError(403,"wrong_role");
          await traceAuth("login", native(req) ? "android" : "browser", async step => {
            const within = loginBudget();
            // Sign-in is a mutation. Never automatically replay a password.
            const signed = await step("sign_in", () => within(() =>
              neon.action("/sign-in/email", {email: email(body), password: password(body, 1)})));
            if (!signed) throw new ApiError(503, "auth_unavailable");
            const retry = loginStageRetry();
            const identity = await retry(() => step("provider_session",
              () => within(() => neon.identity(signed))), transientProvider);
            const credential = identity.renewedToken ?? signed;
            const user = await retry(() => step("local_account", async () => {
              // Only a fresh, verified native Admin login can consume the exact subject reservation.
              // A newly granted Owner must sign in again after sessionValidAfter is advanced.
              if (adminLogin && await within(() => claimControlOwner(db,identity)))
                throw new ApiError(409,"owner_relogin_required");
              return within(() => accountFor(db, identity, adminLogin, adminLogin));
            }), transientAccount).catch(async error=>{
                if(error instanceof ApiError&&(error.status===403||error.status===409||error.code==="npp_paused")){
                  try{await neon.action("/sign-out",{},credential);}catch{/* Never expose a denied login credential. */}
                }
                throw error;
              });
            if (!native(req) && user.role !== "CUSTOMER") {
              try { await neon.action("/sign-out", {}, credential); }
              catch { /* Never expose a rejected browser credential. */ }
              throw new ApiError(403, "wrong_role");
            }
            const account = await step("local_account", () => within(() => publicSessionAccount(db,user)));
            setClientSession(req, res, credential);
            send(res, 200, {user: account});
          });
          return true;
        }
        case "verify-email":
          keys(body, ["email", "otp"]);
          await neon.action("/email-otp/verify-email", {email: email(body), otp: otp(body)});
          break;
        case "resend-verification":
          keys(body, ["email"]);
          await neon.action("/email-otp/send-verification-otp", {email: email(body), type: "email-verification"});
          break;
        case "forgot-password":
          keys(body, ["email"]);
          await neon.action("/email-otp/request-password-reset", {email: email(body)});
          break;
        case "reset-password":
          keys(body, ["email", "otp", "password"]);
          await neon.action("/email-otp/reset-password", {email: email(body), otp: otp(body), password: password(body)});
          break;
        case "logout": {
          keys(body, []);
          // Expire the browser cookie even if parsing or upstream revocation fails.
          // Respond here because the generic error handler strips Set-Cookie.
          clearClientSession(res);
          try {
            const token = sessionToken(req);
            if (token) await neon.action("/sign-out", {}, token);
          } catch (error) {
            if (error instanceof ApiError) send(res, error.status, {error: error.code});
            else send(res, 503, {error: "service_unavailable"});
            return true;
          }
          break;
        }
      }
      send(res, 200, {ok: true});
      return true;
    }

    const token = sessionToken(req);
    if (!token) throw new ApiError(401, "unauthorized");
    const role = isAdmin ? "ADMIN_CHANNEL" : "CUSTOMER";
    if (isAdmin || route === "/api/v1/me") {
      const account = await traceAuth(isAdmin ? "admin_session" : "customer_session",
        native(req) ? "android" : "browser", async step => {
          const user = await authenticatedAccount(db, neon, token, req, res, role, step);
          // Image writes must not borrow the pause-exempt recovery session.
          // The Worker still rejects STAFF and preserves session renewal.
          if (imageUpload) await db.$transaction(async tx=>{
            await assertNppRunning(tx);
            await assertCurrentAdmin(tx,user);
          });
          return isAdmin ? publicAccount(user) :
            await step("local_account", () => publicSessionAccount(db,user));
        });
      send(res, 200, {user: account});
      return true;
    }
    const user = await authenticatedAccount(db, neon, token, req, res, role);
    const customer = await db.customer.findUnique({where: {userId: user.id}, select: profileSelect});
    if (!customer) throw new ApiError(403, "account_unavailable");
    if (route === "/api/v1/me/profile") {
      if (method === "GET") send(res, 200, {profile: {...customer,zalo:(await zaloNumbers(db,[customer.id])).get(customer.id)??null}});
      else {
        const body = await json(req);
        keys(body, ["name", "storeName", "phone", "zalo"]);
        const zalo=zaloField(body);
        const profile = await db.$transaction(async tx=>{
          const changed=await tx.customer.update({where: {id: customer.id}, data: {
          name: body.name === undefined ? undefined : field(body, "name", 120),
          storeName: optionalField(body, "storeName", 120), phone: optionalField(body, "phone", 32),
          }, select: profileSelect});
          await saveZalo(tx,customer.id,zalo);
          return {...changed,zalo:(await zaloNumbers(tx,[customer.id])).get(customer.id)??null};
        });
        send(res, 200, {profile});
      }
    } else if (route === "/api/v1/me/invoice") {
      if (method === "GET") {
        send(res, 200, {invoice: await db.customerInvoice.findUnique({where:{customerId:customer.id},
          select:{legalName:true,taxCode:true,billingAddress:true,invoiceEmail:true}})});
      } else {
        const body = await json(req);
        keys(body, ["legalName","taxCode","billingAddress","invoiceEmail"]);
        const data = {legalName:optionalField(body,"legalName",200) ?? null,
          taxCode:optionalField(body,"taxCode",32) ?? null,
          billingAddress:optionalField(body,"billingAddress",500) ?? null,
          invoiceEmail:optionalField(body,"invoiceEmail",254) ?? null};
        if (data.invoiceEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.invoiceEmail))
          throw new ApiError(400,"invalid_email");
        await db.customerInvoice.upsert({where:{customerId:customer.id},create:{customerId:customer.id,...data},update:data});
        send(res,200,{ok:true});
      }
    } else if (route === "/api/v1/me/address-locations") {
      const locations = await db.addressLocation.findMany({where:{address:{customerId:customer.id}},
        select:{addressId:true,latitude:true,longitude:true},take:100});
      send(res,200,{locations});
    } else if (addressId) {
      const where = {id: addressId, customerId: customer.id};
      if (method === "DELETE") {
        const result = await db.customerAddress.deleteMany({where});
        if (result.count !== 1) throw new ApiError(404, "not_found");
      } else {
        const body = await json(req);
        const data = addressFields(body);
        const position = coordinates(body);
        if (position === undefined) {
          // Old installed clients remain compatible before migration.
          // Never silently retain a stale pin after changing a textual address.
          await db.$transaction(async tx=>{
            const old = await tx.customerAddress.findFirst({where,select:{address:true}});
            if (!old) throw new ApiError(404,"not_found");
            const result = await tx.customerAddress.updateMany({where,data});
            if (result.count !== 1) throw new ApiError(404,"not_found");
            if (old.address !== data.address) {
              const tables = await tx.$queryRaw<{name:string}[]>`SELECT name FROM sqlite_master WHERE type='table' AND name='address_locations'`;
              if (tables.length === 1) await tx.addressLocation.deleteMany({where:{addressId}});
            }
          });
        } else {
          await db.$transaction(async tx=>{
            const result = await tx.customerAddress.updateMany({where,data});
            if (result.count !== 1) throw new ApiError(404,"not_found");
            if (position === null) await tx.addressLocation.deleteMany({where:{addressId}});
            else await tx.addressLocation.upsert({where:{addressId},create:{addressId,...position},update:position});
          });
        }
      }
      send(res, 200, {ok: true});
    } else if (method === "GET") {
      const addresses = await db.customerAddress.findMany({where: {customerId: customer.id}, select: addressSelect,
        orderBy: [{createdAt: "asc"}, {id: "asc"}], take: 100});
      send(res, 200, {addresses});
    } else {
      const body = await json(req);
      const data = addressFields(body);
      const position = coordinates(body);
      const address = await db.$transaction(async tx=>{
        if(await tx.customerAddress.count({where:{customerId:customer.id}})>=100)
          throw new ApiError(400,"address_limit");
        return tx.customerAddress.create({data: {...data, customerId: customer.id,
          ...(position ? {location:{create:position}} : {})}, select: addressSelect});
      });
      send(res, 201, {address});
    }
    return true;
  };
}
