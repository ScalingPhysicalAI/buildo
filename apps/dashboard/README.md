# Looni Dashboard (`apps/dashboard`)

Internal staff dashboard for reviewing data-collection episodes uploaded by the
mobile app (`apps/mobile`): decrypt on the server, play both glasses cameras
with the glove hand pose in sync, annotate (typed or speech-to-text), and
verify. Separate Next.js app, same Postgres as `apps/portal`.

## Roles

| | Super admin (CEO) | Executive |
|---|---|---|
| Collectors / episodes | all | only collectors assigned to them (optionally until a date) |
| Watch decrypted video + gloves | ✓ | ✓ (within their scope) |
| Annotate | ✓ | if granted |
| Verify (approve / reject / re-record) | ✓ | if granted |
| Allot episodes to reviewers | ✓ | — |
| Team, access grants, device keys, STT providers, audit log | ✓ | — |

Executives never receive device keys. "Giving an executive access" means a
**grant** (executive → collectors, optional expiry); the server decrypts for
them inside that scope and logs every view.

## Local setup

```bash
pnpm install
cp apps/dashboard/.env.example apps/dashboard/.env.local   # fill in; KEK: pnpm --filter @looni/dashboard kek:generate
# Migrations live in apps/portal/prisma (single owner). Apply them to your DB:
pnpm --filter @buildo/portal exec prisma migrate deploy
pnpm --filter @looni/dashboard keys:import ../portal/keys/server_keys.json
pnpm --filter @looni/dashboard staff:create-admin --email you@company.com --name "Your Name"
pnpm dev:dashboard                                          # http://localhost:3100
```

Trying it with no production data: point `DATABASE_URL` at a throwaway local
Postgres, set `LOCAL_EPISODES_DIR=../portal/.decrypted-episodes`, and run
`pnpm --filter @looni/dashboard exec tsx scripts/dev-seed-local.ts` (refuses
non-localhost databases).

`pnpm --filter @looni/dashboard verify:decrypt` checks the Node decryptor
byte-for-byte against the hardware team's Python tools' output.

## How decryption works

The phone uploads the episode zip still encrypted (it has no keys). On view:

1. The server fetches the zip from private Blob storage (never the browser).
2. It finds the right device pair by checking each registered key's MAC on the
   first record (a wrong key can't produce a valid MAC).
3. It authenticates and decrypts every record in memory: data channel
   (HKDF + HMAC-SHA256 + AES-CTR), gloves (same scheme, own key), video (SRTP
   AES-CM + HMAC-SHA1 per RFC 3711, then RFC 2435 JPEG reassembly). All in
   `node:crypto`, no Python on the server.
4. The browser receives frames/samples in streamed ranges with `no-store`. A
   small per-instance in-memory cache (10 min) avoids re-decrypting while
   someone scrubs. Nothing decrypted is ever written to disk.

## Security model

- **Keys**: device keys and STT API keys live in the DB wrapped with
  AES-256-GCM under `DASHBOARD_KEK` (bound to their row by AAD). Write-only in
  the UI; only fingerprints are shown. The KEK is only in the host's secret
  store. Keep `server_keys.json` and the master mnemonic offline after import.
- **Accounts**: no self sign-up; super admins are created by CLI. Temporary
  passwords are forced to change; TOTP 2FA is mandatory for super admins in
  production (and for everyone with `STAFF_REQUIRE_2FA=true`).
- **Sessions**: random 256-bit token in a `__Host-`, httpOnly, Secure,
  SameSite=Strict cookie; only its hash is stored. 12 h absolute / 2 h idle.
  Disable, role change, password or 2FA reset signs the person out instantly.
- **Authorization**: every query is scoped server-side (`src/server/access.ts`);
  out-of-scope ids return 404. Capabilities (verify/annotate) are checked per
  route. The last super admin can't be demoted.
- **Web**: Origin check on all mutating API calls (CSRF), strict CSP, no
  framing, `noindex`, login throttling (8/email, 30/IP per 15 min), and a
  viewer-email watermark burned into the playing video.
- **Audit**: append-only `StaffAuditLog` of sign-ins, every decrypted view, and
  every change to people, access, keys and providers (`/audit`).

## Speech-to-text

Recordings have no audio track, so reviewers narrate while the video plays;
each phrase is stamped at that moment of the video (pauses, seeks and speed
changes are tracked). Default: Chrome's Web Speech API (free; Chrome sends the
narration audio to Google). Super admins can add server-side providers in
Settings: any OpenAI-compatible `/audio/transcriptions` endpoint (OpenAI
Whisper, Groq, ...) or Deepgram. Add another kind in `src/server/stt.ts`.

## Deploying

Deploy `apps/portal` first: its build runs `prisma migrate deploy`, which
creates the dashboard's tables. Then deploy the dashboard as its own project
(root directory `apps/dashboard`) on its own hostname, with `DATABASE_URL`,
`DATABASE_URL_UNPOOLED`, `DASHBOARD_KEK`, `BLOB_READ_WRITE_TOKEN` (same store
as the portal) and `STAFF_REQUIRE_2FA=true`, all marked sensitive. The
dashboard runs on the Node runtime; frame ranges are streamed, so responses
aren't bound by the 4.5 MB function limit.
