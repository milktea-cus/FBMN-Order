-- Additive LOT 02 access and immutable sales attribution. No automatic legacy ADMIN elevation.
CREATE TABLE "admin_grants" (
  "userId" TEXT NOT NULL PRIMARY KEY REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "role" TEXT NOT NULL CHECK ("role" IN ('OWNER','STAFF')),
  "ownerSlot" TEXT UNIQUE,
  "sessionValidAfter" DATETIME NOT NULL,
  "lockRevision" TEXT NOT NULL,
  CHECK (("role"='OWNER' AND "ownerSlot" IS NOT NULL AND "ownerSlot"='OWNER') OR ("role"='STAFF' AND "ownerSlot" IS NULL))
);
CREATE TABLE "staff_invitations" (
  "email" TEXT NOT NULL PRIMARY KEY,
  "expiresAt" DATETIME NOT NULL,
  "invitedBy" TEXT NOT NULL,
  "revoked" BOOLEAN NOT NULL DEFAULT false,
  "revision" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "npp_access_state" (
  "id" TEXT NOT NULL PRIMARY KEY CHECK ("id"='local'),
  "paused" BOOLEAN NOT NULL DEFAULT true,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" DATETIME NOT NULL
);
INSERT INTO "npp_access_state" ("id","paused","revision","updatedAt") VALUES ('local',true,1,CURRENT_TIMESTAMP);
CREATE TABLE "access_audit" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "detailsJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "access_audit_targetId_createdAt_idx" ON "access_audit"("targetId","createdAt");
ALTER TABLE "customers" ADD COLUMN "assignedStaffId" TEXT REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "customers_assignedStaffId_idx" ON "customers"("assignedStaffId");
ALTER TABLE "orders" ADD COLUMN "salesStaffId" TEXT REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "orders_salesStaffId_status_completedAt_idx" ON "orders"("salesStaffId","status","completedAt");
-- Reject rewriting historical attribution, including a historical unassigned order.
CREATE TRIGGER "orders_sales_staff_immutable" BEFORE UPDATE OF "salesStaffId" ON "orders"
WHEN NEW."salesStaffId" IS NOT OLD."salesStaffId"
BEGIN SELECT RAISE(ABORT,'sales_staff_immutable'); END;
