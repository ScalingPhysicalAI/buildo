# Looni Dashboard (`apps/dashboard`)

Internal staff dashboard for Looni data collection: watch every uploaded
episode (both glasses cameras + the glove hand pose, in sync) and review it.
Served at
`portal.starforgerobotics.com/looni-dashboard`.

## Architecture: nobody gets keys

```
phone ──(encrypted zip)──▶ private Blob ──▶ portal backend: decrypt pipeline ──▶ private Blob: decrypted/<id>/…
                                              (only place device keys exist)            │
                                                                                         ▼
                                                    Looni Dashboard (no keys) ──▶ authorised staff
```

- **Device keys live only in the portal backend**, in the `LOONI_DEVICE_KEYS`
  secret env var. They're never stored in a database, never shown in any UI,
  and never given to the dashboard, admins or super admins.
- **The pipeline** (`apps/portal/src/lib/episode-pipeline.ts`) runs
  automatically when an upload finishes. It verifies and decrypts the episode
  once, then writes the decrypted artifacts to private storage: JPEG frame
  chunks, glove samples and a manifest. Status per episode is in the
  `EpisodeArtifact` table: PENDING, PROCESSING, READY, FAILED or NO_KEY.
- **The dashboard** reads only those artifacts, after checking the viewer's
  role and access. It has no decryption code and no keys.
- Decryption code lives in `packages/looni-episode`. It's byte-identical to the
  hardware team's Python tools: `pnpm --filter @looni/episode verify`.

## Roles

Two roles. Super admins are never created from the UI (see Deploy, step 4).

| | Super admin | Admin |
|---|---|---|
| Collectors / episodes | all | only the collectors on their team |
| Watch and review | ✓ | ✓ (their team's recordings) |
| Lands on | Overview (every team's backlog) | Review queue |
| Add admins, build teams, ban / delete collectors | ✓ | — |
| Remove a collector from their own team | ✓ | ✓ |
| Skills, data pipeline, audit log | ✓ | — |

A collector is on at most one team, and their admin sees everything they ever
recorded. Moving a collector to another team moves their recordings with them.
Banning a collector blocks their app sign-in and uploads. Deleting an account
erases their personal details; their recordings and reviews are kept.

Only fully uploaded episodes are ever listed. Until the pipeline has decrypted
one, it shows as "Preparing".

## Deploy (Vercel)

1. **Portal project** (existing). Add these env vars, all marked Sensitive:
   - `LOONI_DEVICE_KEYS`: the content of `server_keys.json`, on one line
   - `PIPELINE_SECRET`: generate with `openssl rand -base64 32`
   - `LOONI_DASHBOARD_ORIGIN`: the dashboard project's URL, set after step 2

   Then redeploy. The build applies the migrations.
2. **New project for the dashboard**, from the same repo:
   - Root directory: `apps/dashboard`.
   - Connect the same Neon database and Blob store.
   - Env vars, as listed in `.env.example`:
     `PIPELINE_SECRET` (same value as the portal's), `PORTAL_URL`,
     `DASHBOARD_BASE_PATH=/looni-dashboard`,
     `DASHBOARD_ALLOWED_ORIGINS=https://portal.starforgerobotics.com`.
3. Set the portal's `LOONI_DASHBOARD_ORIGIN` to the dashboard's URL and
   redeploy the portal.
4. Create the first super admin. This is the only way to create one; no
   sign-up exists:
   `pnpm --filter @looni/dashboard staff:create-admin --email you@company.com --name "Your Name"`
   (run with the production `DATABASE_URL`).
5. Decrypt everything uploaded before today:
   `PIPELINE_SECRET=... pnpm --filter @buildo/portal backfill:episodes`.
   It's safe to re-run. Progress and failures show on the **Data pipeline** page.

## Local development

Run the portal with `LOCAL_EPISODES_DIR`, `LOCAL_ARTIFACT_DIR`,
`LOONI_DEVICE_KEYS` and `PIPELINE_SECRET`, and the dashboard with the same
`LOCAL_ARTIFACT_DIR` plus `PORTAL_URL=http://localhost:3000`. Point both at a
local Postgres. `scripts/dev-seed-local.ts` creates demo collectors from local
captures and refuses non-localhost databases. Then run the backfill script
against `http://localhost:3000`.

## Security

- **Sign-in:** email and password; no self sign-up. Temporary passwords must
  be changed at first sign-in.
- **Sessions:** a random 256-bit token in a `__Host-`, httpOnly, Secure,
  SameSite=Strict cookie, stored hashed in the DB. 12 h absolute / 2 h idle.
  Revoked immediately when a user is disabled or has their password reset.
- **Authorization:** every query is scoped server-side
  (`src/server/access.ts`); out-of-scope ids return 404.
- **Web hardening:** origin check on every mutating API call, strict CSP, no
  framing, `noindex`, login throttling, and the viewer's email watermarked into
  the playing video.
- **Pipeline endpoint:** server-to-server only, with a timing-safe
  `PIPELINE_SECRET` check.
- **Audit:** an append-only log of sign-ins, every data view, every change to
  people or access, and every pipeline trigger.
