-- Additive, fail-closed permission. Absence means not approved, including existing customers.
CREATE TABLE "customer_price_access" (
    "customerId" TEXT NOT NULL PRIMARY KEY,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "customer_price_access_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
