CREATE TABLE "ClientStoryEngagement" (
    "id" TEXT NOT NULL,
    "storyId" TEXT NOT NULL,
    "viewerKey" VARCHAR(64) NOT NULL,
    "day" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientStoryEngagement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientStoryEngagement_storyId_viewerKey_day_key" ON "ClientStoryEngagement"("storyId", "viewerKey", "day");

CREATE INDEX "ClientStoryEngagement_storyId_createdAt_idx" ON "ClientStoryEngagement"("storyId", "createdAt");

ALTER TABLE "ClientStoryEngagement" ADD CONSTRAINT "ClientStoryEngagement_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "ClientStory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
