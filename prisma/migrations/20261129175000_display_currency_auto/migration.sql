ALTER TABLE "User"
ADD COLUMN "displayCurrencyMode" TEXT NOT NULL DEFAULT 'AUTO';

UPDATE "User"
SET "displayCurrencyMode" = 'MANUAL'
WHERE "preferredDisplayCurrency" <> 'USD';
