-- LOT 04A: additive only. No existing row or table rewritten.
CREATE TABLE "customer_invoices" (
    "customerId" TEXT NOT NULL PRIMARY KEY,
    "legalName" TEXT,
    "taxCode" TEXT,
    "billingAddress" TEXT,
    "invoiceEmail" TEXT,
    CONSTRAINT "customer_invoices_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "address_locations" (
    "addressId" TEXT NOT NULL PRIMARY KEY,
    "latitude" REAL NOT NULL CHECK(typeof("latitude") IN ('real','integer') AND "latitude" BETWEEN -90 AND 90),
    "longitude" REAL NOT NULL CHECK(typeof("longitude") IN ('real','integer') AND "longitude" BETWEEN -180 AND 180),
    CONSTRAINT "address_locations_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "customer_addresses" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "product_details" (
    "productId" TEXT NOT NULL PRIMARY KEY,
    "description" TEXT NOT NULL DEFAULT '',
    "optionName1" TEXT,
    "optionName2" TEXT,
    CONSTRAINT "product_details_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "product_variants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "value1" TEXT NOT NULL,
    "value2" TEXT NOT NULL DEFAULT '',
    "priceVnd" BIGINT CHECK("priceVnd" IS NULL OR (typeof("priceVnd") = 'integer' AND "priceVnd" >= 0 AND "priceVnd" <= 1000000000000)),
    "imageKey" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "product_variants_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "product_variants_sku_key" ON "product_variants"("sku");
CREATE UNIQUE INDEX "product_variants_productId_value1_value2_key" ON "product_variants"("productId", "value1", "value2");
CREATE INDEX "product_variants_productId_active_idx" ON "product_variants"("productId", "active");
