-- LOT 05: new customer carts and immutable checkout metadata; no changes to existing tables.
CREATE TABLE "customer_carts" (
  "customerId" TEXT NOT NULL PRIMARY KEY,
  "version" TEXT NOT NULL,
  "linesJson" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "customer_carts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "order_checkouts" (
  "orderId" TEXT NOT NULL PRIMARY KEY,
  "requestHash" TEXT NOT NULL,
  "snapshotJson" TEXT NOT NULL,
  CONSTRAINT "order_checkouts_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
