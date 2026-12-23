CREATE TYPE "ClientStoryCommentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "ClientStoryComment" (
    "id" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "content" VARCHAR(1000) NOT NULL,
    "status" "ClientStoryCommentStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "moderatedAt" TIMESTAMP(3),
    "moderatedById" TEXT,
    CONSTRAINT "ClientStoryComment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientStoryLike" (
    "id" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientStoryLike_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientStoryLike_storyId_userId_key" ON "ClientStoryLike"("storyId", "userId");
CREATE INDEX "ClientStoryComment_storyId_status_createdAt_idx" ON "ClientStoryComment"("storyId", "status", "createdAt");
CREATE INDEX "ClientStoryComment_userId_createdAt_idx" ON "ClientStoryComment"("userId", "createdAt");
CREATE INDEX "ClientStoryLike_storyId_createdAt_idx" ON "ClientStoryLike"("storyId", "createdAt");
CREATE INDEX "ClientStoryLike_userId_createdAt_idx" ON "ClientStoryLike"("userId", "createdAt");

ALTER TABLE "ClientStoryComment" ADD CONSTRAINT "ClientStoryComment_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "ClientStory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientStoryComment" ADD CONSTRAINT "ClientStoryComment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientStoryComment" ADD CONSTRAINT "ClientStoryComment_moderatedById_fkey" FOREIGN KEY ("moderatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ClientStoryLike" ADD CONSTRAINT "ClientStoryLike_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "ClientStory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientStoryLike" ADD CONSTRAINT "ClientStoryLike_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClientStoryComment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientStoryLike" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "ClientStoryComment", "ClientStoryLike" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE "ClientStoryComment", "ClientStoryLike" FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE "ClientStoryComment", "ClientStoryLike" FROM authenticated';
    END IF;
END
$$;
