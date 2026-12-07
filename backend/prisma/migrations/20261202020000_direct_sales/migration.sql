-- LOT 07A: transactional dependency-ordered rebuild; foreign keys remain enabled.
-- All existing dependent rows are copied, compared in both directions, and counted.
BEGIN IMMEDIATE;
CREATE TABLE "_lot07a_customers" AS SELECT * FROM "customers";
CREATE TABLE "_lot07a_customer_addresses" AS SELECT * FROM "customer_addresses";
CREATE TABLE "_lot07a_customer_invoices" AS SELECT * FROM "customer_invoices";
CREATE TABLE "_lot07a_customer_carts" AS SELECT * FROM "customer_carts";
CREATE TABLE "_lot07a_orders" AS SELECT * FROM "orders";
CREATE TABLE "_lot07a_address_locations" AS SELECT * FROM "address_locations";
CREATE TABLE "_lot07a_order_items" AS SELECT * FROM "order_items";
CREATE TABLE "_lot07a_order_status_history" AS SELECT * FROM "order_status_history";
CREATE TABLE "_lot07a_order_checkouts" AS SELECT * FROM "order_checkouts";
CREATE TABLE "_lot07a_order_revisions" AS SELECT * FROM "order_revisions";
DROP TABLE "order_revisions";
DROP TABLE "order_checkouts";
DROP TABLE "order_status_history";
DROP TABLE "order_items";
DROP TABLE "address_locations";
DROP TABLE "orders";
DROP TABLE "customer_carts";
DROP TABLE "customer_invoices";
DROP TABLE "customer_addresses";
DROP TABLE "customers";
CREATE TABLE "customers" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT,
  "code" TEXT,
  "name" TEXT NOT NULL,
  "storeName" TEXT,
  "phone" TEXT,
  "notes" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "customers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "customers_userId_key" ON "customers"("userId");
CREATE UNIQUE INDEX "customers_code_key" ON "customers"("code");
INSERT INTO "customers" SELECT * FROM "_lot07a_customers";
CREATE TABLE "customer_addresses" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "customerId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "customer_addresses_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "customer_addresses_customerId_idx" ON "customer_addresses"("customerId");
INSERT INTO "customer_addresses" SELECT * FROM "_lot07a_customer_addresses";
CREATE TABLE "customer_invoices" (
    "customerId" TEXT NOT NULL PRIMARY KEY,
    "legalName" TEXT,
    "taxCode" TEXT,
    "billingAddress" TEXT,
    "invoiceEmail" TEXT,
    CONSTRAINT "customer_invoices_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "customer_invoices" SELECT * FROM "_lot07a_customer_invoices";
CREATE TABLE "customer_carts" (
  "customerId" TEXT NOT NULL PRIMARY KEY,
  "version" TEXT NOT NULL,
  "linesJson" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "customer_carts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "customer_carts" SELECT * FROM "_lot07a_customer_carts";
CREATE TABLE "orders" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "customerId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','CONFIRMED','DELIVERING','COMPLETED','CANCELLED')),
  "totalVnd" BIGINT NOT NULL CHECK(typeof(totalVnd) = 'integer' AND totalVnd >= 0),
  "recipient" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "addressSnapshot" TEXT NOT NULL,
  "notes" TEXT,
  "completedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "orders_code_key" ON "orders"("code");
CREATE UNIQUE INDEX "orders_customerId_idempotencyKey_key" ON "orders"("customerId", "idempotencyKey");
CREATE INDEX "orders_customerId_createdAt_idx" ON "orders"("customerId", "createdAt");
CREATE INDEX "orders_status_completedAt_idx" ON "orders"("status", "completedAt");
INSERT INTO "orders" SELECT * FROM "_lot07a_orders";
CREATE TABLE "address_locations" (
    "addressId" TEXT NOT NULL PRIMARY KEY,
    "latitude" REAL NOT NULL CHECK(typeof("latitude") IN ('real','integer') AND "latitude" BETWEEN -90 AND 90),
    "longitude" REAL NOT NULL CHECK(typeof("longitude") IN ('real','integer') AND "longitude" BETWEEN -180 AND 180),
    CONSTRAINT "address_locations_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "customer_addresses" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "address_locations" SELECT * FROM "_lot07a_address_locations";
CREATE TABLE "order_items" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "orderId" TEXT NOT NULL,
  "productId" TEXT,
  "skuSnapshot" TEXT NOT NULL,
  "nameSnapshot" TEXT NOT NULL,
  "unitSnapshot" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL CHECK(typeof(quantity) = 'integer' AND quantity > 0),
  "unitPriceVnd" BIGINT NOT NULL CHECK(typeof(unitPriceVnd) = 'integer' AND unitPriceVnd >= 0),
  "lineTotalVnd" BIGINT NOT NULL CHECK(typeof(lineTotalVnd) = 'integer' AND lineTotalVnd >= 0),
  CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "order_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "order_items_orderId_idx" ON "order_items"("orderId");
CREATE INDEX "order_items_productId_idx" ON "order_items"("productId");
CREATE INDEX "order_items_skuSnapshot_idx" ON "order_items"("skuSnapshot");
INSERT INTO "order_items" SELECT * FROM "_lot07a_order_items";
CREATE TABLE "order_status_history" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "orderId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "fromStatus" TEXT CHECK(fromStatus IS NULL OR fromStatus IN ('NEW','CONFIRMED','DELIVERING','COMPLETED','CANCELLED')),
  "toStatus" TEXT NOT NULL CHECK(toStatus IN ('NEW','CONFIRMED','DELIVERING','COMPLETED','CANCELLED')),
  "note" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "order_status_history_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "order_status_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "order_status_history_orderId_createdAt_idx" ON "order_status_history"("orderId", "createdAt");
CREATE INDEX "order_status_history_actorId_idx" ON "order_status_history"("actorId");
INSERT INTO "order_status_history" SELECT * FROM "_lot07a_order_status_history";
CREATE TABLE "order_checkouts" (
  "orderId" TEXT NOT NULL PRIMARY KEY,
  "requestHash" TEXT NOT NULL,
  "snapshotJson" TEXT NOT NULL,
  CONSTRAINT "order_checkouts_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "order_checkouts" SELECT * FROM "_lot07a_order_checkouts";
CREATE TABLE "order_revisions" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "orderId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK(kind IN ('EDIT','STATUS')),
  "reason" TEXT NOT NULL,
  "beforeJson" TEXT NOT NULL,
  "afterJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "order_revisions_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "order_revisions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "order_revisions_orderId_createdAt_idx" ON "order_revisions"("orderId", "createdAt");
INSERT INTO "order_revisions" SELECT * FROM "_lot07a_order_revisions";
CREATE TABLE "_lot07a_check" ("ok" INTEGER NOT NULL CHECK("ok"=1));
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "customers")=(SELECT count(*) FROM "_lot07a_customers") AND NOT EXISTS(SELECT * FROM "customers" EXCEPT SELECT * FROM "_lot07a_customers") AND NOT EXISTS(SELECT * FROM "_lot07a_customers" EXCEPT SELECT * FROM "customers") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "customer_addresses")=(SELECT count(*) FROM "_lot07a_customer_addresses") AND NOT EXISTS(SELECT * FROM "customer_addresses" EXCEPT SELECT * FROM "_lot07a_customer_addresses") AND NOT EXISTS(SELECT * FROM "_lot07a_customer_addresses" EXCEPT SELECT * FROM "customer_addresses") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "customer_invoices")=(SELECT count(*) FROM "_lot07a_customer_invoices") AND NOT EXISTS(SELECT * FROM "customer_invoices" EXCEPT SELECT * FROM "_lot07a_customer_invoices") AND NOT EXISTS(SELECT * FROM "_lot07a_customer_invoices" EXCEPT SELECT * FROM "customer_invoices") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "customer_carts")=(SELECT count(*) FROM "_lot07a_customer_carts") AND NOT EXISTS(SELECT * FROM "customer_carts" EXCEPT SELECT * FROM "_lot07a_customer_carts") AND NOT EXISTS(SELECT * FROM "_lot07a_customer_carts" EXCEPT SELECT * FROM "customer_carts") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "orders")=(SELECT count(*) FROM "_lot07a_orders") AND NOT EXISTS(SELECT * FROM "orders" EXCEPT SELECT * FROM "_lot07a_orders") AND NOT EXISTS(SELECT * FROM "_lot07a_orders" EXCEPT SELECT * FROM "orders") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "address_locations")=(SELECT count(*) FROM "_lot07a_address_locations") AND NOT EXISTS(SELECT * FROM "address_locations" EXCEPT SELECT * FROM "_lot07a_address_locations") AND NOT EXISTS(SELECT * FROM "_lot07a_address_locations" EXCEPT SELECT * FROM "address_locations") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "order_items")=(SELECT count(*) FROM "_lot07a_order_items") AND NOT EXISTS(SELECT * FROM "order_items" EXCEPT SELECT * FROM "_lot07a_order_items") AND NOT EXISTS(SELECT * FROM "_lot07a_order_items" EXCEPT SELECT * FROM "order_items") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "order_status_history")=(SELECT count(*) FROM "_lot07a_order_status_history") AND NOT EXISTS(SELECT * FROM "order_status_history" EXCEPT SELECT * FROM "_lot07a_order_status_history") AND NOT EXISTS(SELECT * FROM "_lot07a_order_status_history" EXCEPT SELECT * FROM "order_status_history") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "order_checkouts")=(SELECT count(*) FROM "_lot07a_order_checkouts") AND NOT EXISTS(SELECT * FROM "order_checkouts" EXCEPT SELECT * FROM "_lot07a_order_checkouts") AND NOT EXISTS(SELECT * FROM "_lot07a_order_checkouts" EXCEPT SELECT * FROM "order_checkouts") THEN 1 ELSE 0 END;
INSERT INTO "_lot07a_check" SELECT CASE WHEN (SELECT count(*) FROM "order_revisions")=(SELECT count(*) FROM "_lot07a_order_revisions") AND NOT EXISTS(SELECT * FROM "order_revisions" EXCEPT SELECT * FROM "_lot07a_order_revisions") AND NOT EXISTS(SELECT * FROM "_lot07a_order_revisions" EXCEPT SELECT * FROM "order_revisions") THEN 1 ELSE 0 END;
DROP TABLE "_lot07a_customers";
DROP TABLE "_lot07a_customer_addresses";
DROP TABLE "_lot07a_customer_invoices";
DROP TABLE "_lot07a_customer_carts";
DROP TABLE "_lot07a_orders";
DROP TABLE "_lot07a_address_locations";
DROP TABLE "_lot07a_order_items";
DROP TABLE "_lot07a_order_status_history";
DROP TABLE "_lot07a_order_checkouts";
DROP TABLE "_lot07a_order_revisions";
DROP TABLE "_lot07a_check";
CREATE TABLE "customer_activations" (
  "customerId" TEXT NOT NULL PRIMARY KEY,
  "email" TEXT NOT NULL,
  "expiresAt" DATETIME NOT NULL,
  "actorId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_activations_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_activations_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "customer_activations_email_key" ON "customer_activations"("email");
CREATE TABLE "customer_changes" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "customerId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "detailsJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "customer_changes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "customer_changes_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "customer_changes_customerId_createdAt_idx" ON "customer_changes"("customerId", "createdAt");
COMMIT;
