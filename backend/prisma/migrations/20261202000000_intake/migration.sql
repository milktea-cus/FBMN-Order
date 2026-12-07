-- LOT 06: additive admin order audit and per-device durable push deliveries.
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
CREATE TABLE "push_deliveries" (
  "notificationId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SENT','DISCARDED')),
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseId" TEXT,
  "leaseUntil" DATETIME,
  "sentAt" DATETIME,
  PRIMARY KEY ("notificationId", "deviceId"),
  CONSTRAINT "push_deliveries_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "push_deliveries_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "push_deliveries_state_nextAttemptAt_idx" ON "push_deliveries"("state", "nextAttemptAt");
