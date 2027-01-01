# Changelog

All notable changes to forkoff-api are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com); versions follow [SemVer](https://semver.org).
Each release is tagged `v<version>` in git.

## [Unreleased]

### Added
- One phone can use several machines at the same time.
- Encrypted approval requests now trigger a push. It says only "Claude needs you"; the relay never learns what Claude asked.
- Unpairing from the phone removes the pairing on the server.
- Messages up to 8 MB, so images fit.
- Relay tests over real sockets.

### Fixed
- Pairing a machine again is saved, so it survives a server restart.
- A code whose computer has gone no longer breaks that computer's existing pairing.
- A computer is told when its pairing no longer exists.
- The machine is told when the phone connects, disconnects or returns, using the phone's real ID.

### Security
- Routing requires a valid relay token on both sides. A wrong token used to be accepted and saved as the new one.
- The relay no longer forwards encrypted messages from connections that never paired.
- Cloud-paired machines without an account no longer fill the logs with database errors.
- Connections can no longer claim a user's ID. Anything other than a CLI or phone needs a verified login.
- The public device status no longer includes the owner's ID.
- Session updates are accepted only from the computer they belong to.
- Key exchanges carry the new pairing proof, and only a paired device can send as itself.
- Ten wrong pairing codes block an address for 10 minutes. Unpaired connections are limited to 50 per address and 15 minutes.
- Login and other request limits count each visitor separately behind a proxy.
- Updated dependencies with known vulnerabilities.

### Removed
- The prompt queue. Nothing used it, and it stored prompts unencrypted. Its database tables are left in place.

## [1.1.0] - 2026-09-10

### Added
- Self-hosted Claude gateway (dormant unless `GATEWAY_ENABLED=true` + `GATEWAY_TOKEN_ENC_KEY` set in secrets):
  - `/gw/*` raw streaming reverse proxy to api.anthropic.com with per-user credential injection (SSE passthrough, verbatim header forwarding, no body logging)
  - `POST /api/gateway/auth/login` — username/password → revocable opaque gateway key (`fkgw_...`)
  - `POST /api/gateway/auth/signup` — invite-code-gated self-signup, mapped to the code's Claude account
  - `GET /api/gateway/health` — feature-aware health probe
  - Prisma models `claude_accounts`, `gateway_users`, `gateway_keys` (OAuth tokens AES-256-GCM encrypted at rest; scrypt password hashes; key hashes only)
  - `scripts/gateway-admin.ts` — add-account / add-user / map-user / set-invite / rotate-token / revoke-key / disable-user / list

### Changed
- `main.ts` now creates the app with `bodyParser: false` and mounts JSON/urlencoded parsers explicitly after the gateway proxy, preserving `rawBody` behavior for all existing routes.

## [1.0.1] - earlier
Pre-changelog history; see git log.
