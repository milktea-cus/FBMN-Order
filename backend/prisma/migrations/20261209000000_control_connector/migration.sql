-- LOT 06. Persistent instance credential, ordered command receipts and pending verified Owner claim.
CREATE TABLE "control_connector_state" (
  "id" TEXT NOT NULL PRIMARY KEY CHECK ("id"='local'),
  "instanceId" TEXT NOT NULL,
  "credentialId" TEXT NOT NULL,
  "credentialBox" TEXT NOT NULL,
  "enrolled" BOOLEAN NOT NULL DEFAULT false,
  "generation" INTEGER NOT NULL DEFAULT 1 CHECK ("generation">=1),
  "rotatedAt" DATETIME NOT NULL,
  "nextCredentialId" TEXT,
  "nextCredentialBox" TEXT,
  "cursor" INTEGER NOT NULL DEFAULT 0 CHECK ("cursor">=0),
  "updatedAt" DATETIME NOT NULL,
  CHECK (("nextCredentialId" IS NULL)=("nextCredentialBox" IS NULL))
);
CREATE TABLE "control_command_receipts" (
  "commandId" TEXT NOT NULL PRIMARY KEY,
  "revision" INTEGER NOT NULL UNIQUE,
  "fingerprint" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('APPLIED','FAILED')),
  "errorCode" TEXT,
  "acked" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "control_owner_invites" (
  "id" TEXT NOT NULL PRIMARY KEY CHECK ("id"='local'),
  "commandId" TEXT NOT NULL UNIQUE,
  "expectedOwnerId" TEXT,
  "email" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "expiresAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
