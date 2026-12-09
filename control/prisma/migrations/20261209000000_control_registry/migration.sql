CREATE TABLE "Instance" (
  "id" TEXT NOT NULL PRIMARY KEY, "expectedJson" TEXT NOT NULL, "observedJson" TEXT,
  "verifiedAt" DATETIME NOT NULL, "verifiedBy" TEXT NOT NULL, "evidence" TEXT NOT NULL,
  "logoKey" TEXT, "contact" TEXT, "pairHash" TEXT, "pairExpiresAt" DATETIME,
  "credentialId" TEXT, "credentialHash" TEXT, "generation" INTEGER NOT NULL DEFAULT 0,
  "relayHash" TEXT, "relayGeneration" INTEGER NOT NULL DEFAULT 0,
  "enrolledAt" DATETIME, "lastHeartbeat" DATETIME, "buildSha" TEXT,
  "actualPaused" BOOLEAN NOT NULL DEFAULT true, "desiredPaused" BOOLEAN NOT NULL DEFAULT true,
  "accessRevision" INTEGER NOT NULL DEFAULT 1, "cursor" INTEGER NOT NULL DEFAULT 0, "heartbeatCursor" INTEGER NOT NULL DEFAULT 0,
  "ownerJson" TEXT, "initialOwnerJson" TEXT, "pendingOwnerJson" TEXT, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Instance_credentialId_key" ON "Instance"("credentialId");
CREATE TABLE "Resource" ("key" TEXT NOT NULL PRIMARY KEY,"instanceId" TEXT NOT NULL,
  CONSTRAINT "Resource_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE TABLE "RouteCode" ("code" TEXT NOT NULL PRIMARY KEY,"instanceId" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',"revision" INTEGER NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RouteCode_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE INDEX "RouteCode_instanceId_state_idx" ON "RouteCode"("instanceId","state");
CREATE TABLE "Command" ("id" TEXT NOT NULL PRIMARY KEY,"instanceId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,"type" TEXT NOT NULL,"payloadJson" TEXT NOT NULL,"issuedAt" DATETIME NOT NULL,"expiresAt" DATETIME NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',"errorCode" TEXT,"ackAt" DATETIME,
  CONSTRAINT "Command_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX "Command_instanceId_revision_key" ON "Command"("instanceId","revision");
CREATE TABLE "Audit" ("id" TEXT NOT NULL PRIMARY KEY,"instanceId" TEXT NOT NULL,"actor" TEXT NOT NULL,"kind" TEXT NOT NULL,"detail" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "Audit_instanceId_createdAt_idx" ON "Audit"("instanceId","createdAt");
CREATE TABLE "RequestReceipt" ("instanceId" TEXT NOT NULL,"requestId" TEXT NOT NULL,"fingerprint" TEXT NOT NULL,"expiresAt" DATETIME NOT NULL, PRIMARY KEY ("instanceId","requestId"));
CREATE INDEX "RequestReceipt_expiresAt_idx" ON "RequestReceipt"("expiresAt");
