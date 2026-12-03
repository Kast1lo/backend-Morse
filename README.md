# Morse — backend

NestJS API and real-time (WebSocket) server for Morse, a messenger where text is sent character by character as it is typed.

## Requirements

- Node.js 22.12+ (developed on 26)
- Docker with Compose (for PostgreSQL and Redis)

## First run

```bash
cp .env.example .env        # then replace every "change-me" with your own passwords
npm install                 # also generates the Prisma client
npm run infra:up            # starts PostgreSQL, Redis and RustFS (S3 storage), waits until they are healthy
npm run start:dev           # API on http://localhost:4200/api
```

Postgres creates its users and databases only when its volume is first created. If you change
`POSTGRES_PASSWORD` later, either change it inside the database or reset local data with
`docker compose down -v`.

## Structure

```
src/
  main.ts          starts the server
  app.module.ts    root module: CoreModule + feature modules
  app.setup.ts     HTTP security setup (shared with e2e tests)
  core/            infrastructure: config, database (Prisma), Redis, file storage (S3), health checks
  modules/         Morse features, one folder per feature (see modules/README.md)
test/              e2e tests against the real app, Postgres, Redis and RustFS
prisma/            database schema and migrations
```

## Scripts

| Script | What it does |
|---|---|
| `npm run infra:up` / `infra:down` | Start / stop PostgreSQL, Redis and RustFS (data is kept in Docker volumes) |
| `npm run start:dev` | API with reload on change |
| `npm test` | Unit tests |
| `npm run test:e2e` | End-to-end tests against the real Postgres, Redis and RustFS (database `morse_test`, bucket `morse-test`) |
| `npm run test:all` | Both |
| `npm run lint` | oxlint with type information |
| `npm run prisma:migrate` | Create and apply a migration from `prisma/schema.prisma` |

## Endpoints

| Path | Purpose |
|---|---|
| `GET /api/health/live` | The process is up |
| `GET /api/health/ready` | PostgreSQL and Redis answer (503 otherwise) |
| `POST /api/auth/register` | Create an account (email, username, password) and sign in |
| `POST /api/auth/login` | Sign in with email and password |
| `POST /api/auth/logout` | Sign out this browser |
| `POST /api/auth/logout-all` | Sign out every device |
| `GET /api/auth/me` | The signed-in user |
| `GET /api/auth/sessions` | Signed-in devices (IP, browser, last activity) |
| `DELETE /api/auth/sessions/:id` | Sign out one device |
| `POST /api/auth/password` | Change password (current one required); other devices are signed out |
| `POST /api/auth/delete-account` | Delete the account (password required) |
| `GET /api/users/me` | Own profile, email and privacy settings |
| `PATCH /api/users/me` | Change username, display name, bio |
| `PUT /api/users/me/avatar` | Upload an avatar (multipart, field `avatar`; JPEG/PNG/WebP/GIF/AVIF) |
| `DELETE /api/users/me/avatar` | Remove the avatar |
| `GET /api/avatars/:id` | The avatar image (512x512 WebP, signed-in users) |
| `PATCH /api/users/me/privacy` | Discoverable, online status, who can message |
| `GET /api/users/search?q=` | Discoverable users by username prefix (3+ characters, 20 results) |
| `GET /api/users/:username` | Public profile (404 if hidden or missing) |
| `GET /api/conversations` | My conversations, with members' public profiles |
| `POST /api/conversations/direct` | Open the direct conversation with `{ username }` (201 new, 200 existing) |
| `GET /api/conversations/:id` | One of my conversations (404 for anyone else's) |
| `POST /api/rooms` · `GET /api/rooms` | Create a group room / my rooms (owned or joined) |
| `GET · PATCH · DELETE /api/rooms/:id` | View (members, limit and why), rename and delete (owner) |
| `POST /api/rooms/:id/invites` · `GET /api/rooms/invites` | Invite by username (owner, admins) / my pending invites |
| `POST /api/rooms/invites/:id/accept` · `/decline` | Accept (atomic seat check) or decline |
| `POST /api/rooms/:id/join` · `/leave` | Owner rejoins / anyone leaves |
| `DELETE /api/rooms/:id/members/:userId` · `PUT …/role` | Remove a member / make admin (owner) |
| `POST · DELETE /api/rooms/:id/support`, `POST …/support-request` | Pro support of a room (§4 A) |
| `POST · DELETE /api/rooms/:id/ownership-offer`, `POST …/accept` | Ownership transfer with confirmation |
| `GET /api/conversations/:id/materials` | The conversation's library: files and links, newest first (`?before=<id>`, `?q=` search) |
| `POST /api/conversations/:id/materials/links` | Share a link; its page is read once, server-side, for a preview |
| `POST /api/materials/uploads`, `HEAD · PATCH · DELETE …/:id` | Resumable file upload ([tus](https://tus.io)) |
| `GET · DELETE /api/materials/:id` | One material / delete it (author; in rooms also owner and admins) |
| `GET /api/materials/:id/file` | Download (always an attachment; byte ranges supported) |
| `GET /api/materials/:id/preview/thumb\|large` | WebP preview of an image or link page |
| `GET /api/materials/storage` · `GET /api/materials/mine` | My usage and quota / all files I uploaded |
| `/api/docs` | Swagger UI (not served in production) |

Every route requires a signed-in user unless it is marked `@Public()`.

## Rooms and Pro (`src/modules/rooms`)

The business rules are in [docs/rooms-spec.md](docs/rooms-spec.md): Free rooms hold 6 people, Pro
rooms 11 (owner's primary room, a supporting Pro member, or a separately paid room), with 7 days
of grace when Pro is lost and nobody ever removed automatically. The limit is computed by one
pure function (`room-limit.ts`); joins and Pro changes run under a row lock on the room.

## Materials (`src/modules/materials`)

A conversation's library of files and links. Materials stay until deleted (by the author, or in a
room by the owner and admins) or until the conversation goes. Phrases still are never stored.

- **Uploads** use the tus protocol: a file goes in chunks straight to object storage (S3 multipart)
  and an interrupted upload resumes where it stopped, on any server (upload locks are in Redis).
  The size must be declared up front: it is reserved in the uploader's quota at once
  (`STORAGE_QUOTA_FREE_MB` 500 / `STORAGE_QUOTA_PRO_MB` 20480, no other size limit). Unfinished
  uploads are dropped after `UPLOAD_EXPIRE_HOURS`. When Pro ends nothing is deleted; new uploads
  wait until there is room.
- **Background jobs** (BullMQ, same Redis): images are recognised from their bytes and get WebP
  previews (320 and 1600 px) re-encoded by us; link pages are fetched for title, description and
  picture; deleted materials' objects are removed.
- **Downloads** are always `application/octet-stream` attachments with a sandbox CSP and
  `nosniff`, so an uploaded HTML or SVG file can never run in the app's origin.
- **Link previews** are fetched under SSRF rules: http(s) on standard ports only, every resolved
  address must be public (no loopback, private networks, cloud metadata, mapped/NAT64 IPv6),
  checked again on each redirect, 5 s and 1 MB at most (also after decompression), no cookies.
  The page's picture is downloaded and re-encoded by us, so viewers never contact that site.
- Library changes are pushed on the live socket: `material { conv, id, change }`.

## Live typing (`src/modules/live`)

Socket.IO over WebSocket at path `/api/live`, signed in by the session cookie. Every person has
their own line in a conversation; edits are sent in small batches as they are typed.

| Client → server (with acknowledgement) | Answer |
|---|---|
| `join { conv }` | `{ ok, lines, phrases, here, phraseTtlMs }`: what is being typed now and recent phrases |
| `leave { conv }` | `{ ok }` |
| `type { conv, seq, ops, cursor }` | `{ ok, seq }`, or `{ error: 'out_of_sync', line }` to catch up |

| Server → client | When |
|---|---|
| `typed { conv, author, seq, ops, cursor }` | Someone's line changed (`ops`: `{ at, insert }` / `{ at, delete }`, UTF-16 positions) |
| `committed { conv, author, id, text, at, seq }` | A line was finished: its author stopped typing for `LIVE_COMMIT_IDLE_MS` (10 s) |
| `presence { conv, user, here }` | Someone opened or left the conversation (unless they hide their online status) |
| `removed { conv }` | You are no longer in it: you left, were removed, or the room was deleted |
| `material { conv, id, change }` | The library changed: `added`, `updated` (preview ready) or `removed` |

### Staying in sync

- Each line's `seq` grows by exactly 1 per accepted batch and per commit. A client that sees a gap
  for an author sends `join` again: it is idempotent and returns a fresh snapshot without telling
  anyone. After a reconnect the client simply joins its open conversations again.
- A batch whose acknowledgement was lost is resent with the same `seq`; if it had landed, the
  answer is `out_of_sync` with the line at that `seq`, so nothing is applied twice.
- A dropped connection counts as "left" only if the person is not back within
  `LIVE_PRESENCE_GRACE_MS` (5 s), on any device or server.
- Heartbeat every 15 s, 10 s to answer. A client that falls behind by more than
  `LIVE_MAX_BUFFERED_BYTES` (1 MB) is disconnected instead of being buffered for; it reconnects and resyncs.
- Several servers act as one through the Socket.IO Redis adapter: typing, commits, presence,
  removals and sign-outs reach sockets on every server. All live state is in Redis, so losing a
  server loses nothing. `LIVE_MAX_SOCKETS_PER_USER` is counted per server.

Phrases are never stored: a committed phrase stays in Redis for `LIVE_PHRASE_TTL_MS` (30 s), for
people who reconnect, and is then gone. Nothing typed reaches the database or the logs, and Redis
runs without disk persistence.

## Security baseline

Set up in `src/app.setup.ts`, shared by `main.ts` and the e2e tests:

- Configuration is validated at startup (`src/core/config/env.validation.ts`): the app refuses to start with missing or unsafe values, such as a wildcard CORS origin or http origins in production.
- Helmet security headers, no `X-Powered-By`.
- CORS limited to the origins listed in `CORS_ORIGINS`.
- Global validation: unknown fields are rejected, types are enforced.
- Body size limit (`BODY_LIMIT`, 100 kB by default).
- Global rate limiting; `TRUST_PROXY` controls whether `X-Forwarded-For` is believed (0 locally, 1 behind Dokploy).
- Internal errors and dependency failures are never sent to the client; credentials and query strings are kept out of logs.
- Postgres, Redis and RustFS listen on 127.0.0.1 only and require passwords.

Authentication (`src/modules/auth`, built on `@nestjs/authentication`):

- Server-side sessions in a `__Host-sid` cookie (HttpOnly, Secure, SameSite=Lax). The database stores only the SHA-256 of each token.
- Passwords hashed with scrypt; an unknown email still runs a full hash check, so timing does not reveal registered emails.
- Sessions end after `SESSION_ABSOLUTE_TTL_DAYS`, or after `SESSION_IDLE_TTL_DAYS` without activity.
- Brute force: a strict per-IP limit on password routes (`AUTH_THROTTLE_*`) and a per-account lock after `LOGIN_MAX_FAILURES` failures (`LOGIN_LOCK_SEC`), for registered and unknown emails alike.
- Cross-site writes are refused (`enableCsrfProtection`), except from the frontend origins in `CORS_ORIGINS`.
- The session store is checked against the package's own store contract suite (`test/session-store.e2e-spec.ts`).
- Password change and account deletion re-check the password; failures count towards the same account lock.

Profiles (`src/modules/users`):

- Emails are never shown to other users; hidden profiles answer exactly like missing ones.
- Reserved usernames (admin, support, morse...) and their look-alikes cannot be taken.
- Display names and bios refuse control, invisible and bidi-override characters (spoofing).
- Search escapes LIKE wildcards and needs at least 3 characters.
- Avatars are re-encoded to 512x512 WebP: EXIF (GPS location) and anything hidden in the file is dropped.
  SVG is refused, the format is detected from the contents, oversized and "bomb" images are refused
  before decoding, uploads are size-capped and rate-limited per IP.
- Avatar URLs use a random id that changes with every upload; replaced files are deleted.
- The storage bucket is private: files are only served through the API.
- A unit test keeps invisible and bidi-control characters out of the source code (Trojan Source).

Live typing:

- Sockets are signed in on the handshake by the session cookie; the author of every edit is the
  socket's user, never a field of the message.
- WebSocket only (no long-polling), and the handshake's Origin must be the frontend
  (cross-site WebSocket hijacking).
- Signing out cuts the session's sockets at once; every socket's session is re-checked every
  `LIVE_AUTH_RECHECK_MS` (expiry, password change, revocation from another device, account deletion).
- Strict message parsing; bidi overrides, control characters and broken surrogates are refused.
- 16 KB frames, 4000-character lines, per-socket rate limits, at most `LIVE_MAX_SOCKETS_PER_USER`
  connections per user; sockets that keep misbehaving are disconnected.
- Line writes and commits are atomic Lua scripts: safe with several tabs and several servers.
