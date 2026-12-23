# Render and Build Status

## Verified Render Corrections

- Repository: `https://github.com/aurevia24/A`
- Branch: `main`
- Root directory: `Aurevia-main/Aurevia/aurevia`
- Auto-deploy: disabled
- Build command: `npm ci --include=dev && npm run build`
- Start command: `npm start`
- Health check path: `/api/health`
- Public URL: `https://aurevia-et63.onrender.com`

## Public Availability

- Homepage: HTTP 200
- Health endpoint: HTTP 200
- Health response reported `database: ok`
- Health timestamp: `2026-12-20T11:00:55.001Z`

## Database Credentials

The public database-backed health check was successful. The workspace shell does not contain `DATABASE_URL` or `DIRECT_URL`, so no live migration or backup operation was attempted.

## Build Configuration

- Production build switched to Webpack.
- `experimental.webpackMemoryOptimizations` enabled.
- `experimental.webpackBuildWorker` disabled.
- Existing `experimental.cpus: 1` retained.
- Package build and typecheck Node heaps lowered to 1536 MB.
