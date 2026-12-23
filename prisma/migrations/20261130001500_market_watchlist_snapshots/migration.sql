CREATE TABLE "MarketWatchlistSnapshot" (
    "userId" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MarketWatchlistSnapshot_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "MarketWatchlistSnapshot"
ADD CONSTRAINT "MarketWatchlistSnapshot_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
