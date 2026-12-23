# Deployment Verification

- Render service: `srv-dbutigek1f9s73akup20`
- Render service: Aurevia
- Public URL: `https://aurevia-et63.onrender.com`
- Repository: `https://github.com/aurevia24/A`
- Branch: `main`
- Root directory: `Aurevia-main/Aurevia/aurevia`
- Native Auto-Deploy: disabled
- Deployment ID: `dep-dcjrgcu1egvs73clbo2g`
- Deployed commit: `1a41041e67e71a63c6b543e36f0c6975329ab6bd8fbdc4236f54c0b4ee658f59`
- Terminal Render status: `live`

## Public Checks

- Homepage: HTTP 200
- `/api/health`: HTTP 200, database `ok`
- `/login`: HTTP 200
- `/dashboard`: HTTP 200
- `/api/wallet`: HTTP 401 for unauthenticated access
- `/api/health/market`: HTTP 200, degraded provider health

## Provider Health

- Binance: healthy/current
- CoinGecko: healthy/current
- Frankfurter: stale
- Yahoo Finance: unavailable/no fresh quote
- Stooq: unavailable/no fresh quote

## Database Migration

Live production migration status was not checked from the workspace because live `DATABASE_URL` and `DIRECT_URL` values were unavailable. The public health endpoint confirms database connectivity, but no live backup or migration was created or applied.
