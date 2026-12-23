CREATE TABLE "WorkspacePreferenceSnapshot" (
    "userId" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspacePreferenceSnapshot_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "WorkspacePreferenceSnapshot"
ADD CONSTRAINT "WorkspacePreferenceSnapshot_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
