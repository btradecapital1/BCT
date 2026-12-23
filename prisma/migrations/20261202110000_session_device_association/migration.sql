ALTER TABLE "SecuritySession" ADD COLUMN "deviceIdHash" TEXT;

CREATE INDEX "SecuritySession_userId_deviceIdHash_idx" ON "SecuritySession"("userId", "deviceIdHash");
