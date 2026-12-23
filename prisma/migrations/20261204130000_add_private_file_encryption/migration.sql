ALTER TABLE "User"
ADD COLUMN "avatarEncryptionVersion" INTEGER;

CREATE TABLE "UserEncryptionIdentity" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "algorithm" VARCHAR(64) NOT NULL DEFAULT 'RSA-OAEP-3072-SHA256',
    "publicKey" TEXT NOT NULL,
    "recoveryCiphertext" TEXT NOT NULL,
    "recoverySalt" VARCHAR(64) NOT NULL,
    "recoveryIv" VARCHAR(64) NOT NULL,
    "recoveryIterations" INTEGER NOT NULL DEFAULT 600000,
    "recoveryVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "UserEncryptionIdentity_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PrivateFileKeyEnvelope" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "area" VARCHAR(32) NOT NULL,
    "storageKey" VARCHAR(255) NOT NULL,
    "recipientIdentityId" TEXT NOT NULL,
    "envelopeVersion" INTEGER NOT NULL DEFAULT 1,
    "wrappedFileKey" TEXT NOT NULL,
    "contentType" VARCHAR(128),
    "originalSize" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "PrivateFileKeyEnvelope_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserEncryptionIdentity_userId_version_key"
ON "UserEncryptionIdentity"("userId", "version");

CREATE INDEX "UserEncryptionIdentity_userId_revokedAt_idx"
ON "UserEncryptionIdentity"("userId", "revokedAt");

CREATE UNIQUE INDEX "PrivateFileKeyEnvelope_area_storageKey_recipientIdentityId_key"
ON "PrivateFileKeyEnvelope"("area", "storageKey", "recipientIdentityId");

CREATE INDEX "PrivateFileKeyEnvelope_recipientIdentityId_area_revokedAt_idx"
ON "PrivateFileKeyEnvelope"("recipientIdentityId", "area", "revokedAt");

CREATE INDEX "PrivateFileKeyEnvelope_ownerId_area_storageKey_idx"
ON "PrivateFileKeyEnvelope"("ownerId", "area", "storageKey");

ALTER TABLE "UserEncryptionIdentity"
ADD CONSTRAINT "UserEncryptionIdentity_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PrivateFileKeyEnvelope"
ADD CONSTRAINT "PrivateFileKeyEnvelope_ownerId_fkey"
FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PrivateFileKeyEnvelope"
ADD CONSTRAINT "PrivateFileKeyEnvelope_recipientIdentityId_fkey"
FOREIGN KEY ("recipientIdentityId") REFERENCES "UserEncryptionIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserEncryptionIdentity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PrivateFileKeyEnvelope" ENABLE ROW LEVEL SECURITY;
