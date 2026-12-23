# Aurevia Outstanding Repairs

**Status: PARTIALLY VERIFIED — NOT READY FOR PRODUCTION**

## 1. Issues Discovered

### FIXED: Build and TypeScript heap defaults

The repository build and typecheck scripts used 2048 MB Node heaps. The current environment has a 5,271,683,072-byte cgroup limit, no swap, and high VS Code process memory usage. The scripts were lowered to 1536 MB.

Changed:

- `package.json`: build heap 2048 MB -> 1536 MB
- `package.json`: typecheck heap 2048 MB -> 1536 MB
- Existing `next.config.mjs` already limits Next.js build concurrency with `experimental.cpus: 1`.

### BLOCKED: Full production build

Prisma generation succeeded. Next.js reached optimized production compilation but was externally terminated with exit code 143. A separate webpack retry at 768 MB hit Node heap exhaustion; a webpack retry at 1536 MB was terminated. No source compilation error was recorded before termination.

### BLOCKED: Full TypeScript

Direct `tsc --noEmit` with a 1536 MB heap was externally terminated with exit code 143. No source TypeScript diagnostics were returned before termination.

### BLOCKED: Live database migration

No `DATABASE_URL` or `DIRECT_URL` was available. The disposable isolated `_e2e` database is the only database that migration status was exercised against. No live migration or backup was attempted.

### BLOCKED: Repository/Render authority

The current GitHub remote is `https://github.com/aurevia24/A`. Render service `srv-dbutigek1f9s73akup20` is configured for `https://github.com/aurevia41/A`. The repositories are not assumed interchangeable.

Render service configuration:

- Branch: `main`
- Root directory: `Aurevia-main/Aurevia/aurevia/`
- Auto-deploy trigger: `commit`
- Build command: `npm ci --include=dev && npm run lint && npm run typecheck && npm test && npm run build`
- Start: `npm start`
- Health check path: unset
- Latest live deployment: `d813acf885efa5895f34283daf506beb8bccdf63030a1f8dacb3fdb1d0ede01d`

### BLOCKED: Public Render availability

The public homepage and `/api/health/route` timed out after 30 seconds.

The Render environment-variable inventory lacks the required database and auth/public-origin names including `DATABASE_URL`, `DIRECT_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL`, `CRON_SECRET`, and Supabase application URL fields. Values were not read or exposed.
