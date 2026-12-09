# LOT 05 — Hạ tầng FBMN độc lập

## Đã đọc lại trực tiếp ngày 09/12/2026

- Neon project `proud-band-54677600`, production branch `br-bold-lab-biryypyp`; Better Auth base URL ghi trong manifest. SMTP Resend `otp@fbmn.vn` đang cấu hình; chủ dự án xác nhận nhận mail 08/12. Bật OTP lúc đăng ký, yêu cầu xác minh, revoke session khi reset; tắt localhost, trusted origin đúng `https://fbmn-order.pages.dev`, tên Futurebook Miền Nam. Google còn shared credentials, chưa đủ production.
- Cloudflare account theo manifest: R2 `fbmn-order-images`, `fbmn-order-admin-releases`, APAC, managed public URL tắt, không custom domain. Logo blob `4846149a3796c95c85462d5882764db143cd1331` (3630 bytes) tại `branding/fbmn-transparent-logo.webp`. Pages `fbmn-order`, main, direct upload, chưa deployment; không Git auto preview.
- Worker chỉ công khai đúng object logo, bucket vẫn private. URL logo lấy từ `FBMN_IMAGE_ORIGIN` đã đối chiếu expected instance; không thêm biến branding. Worker entrypoint vẫn khóa đến khi provider binding được xác minh.

## OTP và reset

`backend/src/auth-email-brand.ts` sở hữu toàn bộ mẫu tiếng Việt, logo và chữ ký. `POST /webhooks/neon-auth` xác minh detached Ed25519 JWS từ JWKS issuer (timestamp + raw body, double base64url), endpoint ID, event UUID, OTP purpose, email-only, hết hạn. Giới hạn request, từ chối redirect, cache JWKS/rate-limit refresh, Resend idempotency key theo issuer+event (24h > 5 phút freshness). Không log OTP, email, credential hay lỗi provider. Giữ RESEND_API_KEY trong Prisma runtime. Contract: https://neon.com/docs/auth/guides/webhooks và https://resend.com/docs/dashboard/emails/idempotency-keys.

Chỉ chuyển từ SMTP sang webhook khi endpoint backend và Worker production đã xác minh; logo HTTPS HEAD/GET đúng bytes, sender/domain và quyền API key hợp lệ, smoke signup/reset thật. Neon subscribed send.otp thay thế delivery mặc định, không gửi song song. Nếu lỗi, tắt webhook trở về SMTP. Không tự kích hoạt bằng CI. Không đưa OTP/credential vào Issue. OAuth Google cần credential riêng và callback/state/PKCE gắn NPP theo supported Neon SDK; chưa bật vì thiếu App Links/platform origin, API và OAuth credentials.

## Schema và push

- `backend/scripts/fbmn-baseline.mjs` pin đủ 12 Git blob, replay trong SQLite in-memory để lấy final schema, gồm constraints/triggers LOT02/03; atomic empty-only initializer với receipt riêng, NPP paused, không seed OWNER/customer/product/order. Từ chối target có schema lạ hoặc thiếu receipt. Chạy fixture libSQL local và kiểm bundle trong CI. Không dùng legacy `turso-production.mjs` cho FBMN hoặc Prisma local migrate vào remote.
- Native registration chỉ ADMIN. Admin FCM và native outbox không gửi Customer token. Inbox và revoke vẫn hoạt động; Customer relay thuộc LOT06. PWA Web Push/VAPID riêng; production fail closed nếu thiếu credential.
- Prisma Compute descriptor dùng RESEND_API_KEY đã có; FBMN runtime tên chuẩn, legacy aliases local only. Entry point và workflow production vẫn khóa. OWNER bootstrap phải theo verified Neon subject, không grant bằng email và không tự unpause.

## Blocker live

1. Prisma service ID/API origin, runtime bindings và scope token chưa xác minh live; xác minh Turso scoped credential, schema, backup/restore trước chạy initializer. Không suy ra credential từ URL. Chưa migration production.
2. GitHub connector không cho đọc Environment/Actions Secrets endpoints. Chưa xác minh FBMN_POLICY_READ_TOKEN (fine-grained, Environments read), main-only protected policy và độc lập provider inventory. Giữ preflight-only, productionEnabled=false; runner production chưa được phép chạy.
3. Worker ảnh/APK riêng/origin public, Pages edge, OIDC, VAPID, Admin wrap key, Firebase projects/apps/service credentials, Google OAuth, resolver/relay host, App Links signer fingerprint. Chưa có quyền connector đủ để xác minh Prisma/Turso/Firebase. Không dùng tài nguyên Tân Đô, không preview.
4. CI/review/merge/main CI, smoke auth/role/price/push/switch và QA screenshot LOT04 còn thiếu. Không tick LOT05 hoặc production sẵn sàng chỉ vì fixture xanh.

PWA proxy uses `FBMN_API_ORIGIN`, `FBMN_WEB_ORIGIN`, `FBMN_WEB_PUSH_EDGE_KEY`; auth origin is the same verified Pages origin (no duplicate binding). VAPID contact is that NPP's configured origin; old Tân Đô host removed from active sender. Image upload requires explicit OWNER, consistent with catalog writes. Legacy production smoke/gate scripts remain locked, not valid deployment tools.

Review fixes: Node 22.12 baseline test explicitly enables experimental SQLite. JWKS failures allow a maximum of three coalesced refresh attempts per 10s window; success throttles unknown kids. Optional malformed Resend key disables only the webhook, preserving existing SMTP/API startup. Authenticated capability denials for Customer native push and STAFF image upload preserve the validated session renewal without granting access; ordinary auth/role denials still suppress credentials.
