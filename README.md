# nx-cache-server-bun

A small, self-hosted **Nx Remote Cache** server built on **Bun**.

It implements the Nx “self-hosted remote cache” HTTP API and adds a tiny admin API to manage access tokens.

## Features

- Nx remote cache endpoints
  - `GET /v1/cache/:hash` (download)
  - `PUT /v1/cache/:hash` (upload)
- Token-based auth
  - **readonly** tokens can download
  - **full** tokens can download + upload
  - an **admin token** can manage tokens and also has **full** access
- Storage strategies
  - local filesystem (default)
  - S3-compatible storage (AWS S3, MinIO, etc.)
- SQLite-backed token store

## Quickstart

### 1) Start the server

```sh
bun install
export ADMIN_TOKEN="$(openssl rand -hex 32)"
bun run serve
```

`ADMIN_TOKEN` must be at least 32 characters — see [Security](#security) for why. The examples
below reuse the exported value.

The server starts on `http://localhost:3000` by default.

### 2) Create a token (admin API)

Create a **full** token (can read/write cache):

```sh
curl -sS -X POST \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  "http://localhost:3000/v1/admin/tokens" \
  -d '{"id":"CI","permission":"full"}'
```

The response body contains the generated token value. **Store it now** — only a SHA-256 hash is persisted, so the value cannot be retrieved later.

List tokens (ids and permissions only, values are never stored):

```sh
curl -sS \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://localhost:3000/v1/admin/tokens"
```

Delete a token by id:

```sh
curl -sS -X DELETE \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  "http://localhost:3000/v1/admin/tokens/<token-id>"
```

## Configure Nx

In your Nx workspace, set the following environment variables for the process that runs Nx (local dev, CI job, etc.):

- `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` – base URL of this server
  - example: `https://cache.example.com`
- `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` – a token value with `readonly` or `full` permission

Example:

```sh
export NX_SELF_HOSTED_REMOTE_CACHE_SERVER="http://localhost:3000"
export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="<token-from-admin-api>"
```

Then run Nx normally (e.g. `nx build`, `nx test`, etc.).

## Environment variables

### Required

- `ADMIN_TOKEN`
  - Secret token used to authenticate to the admin API.
  - Anyone with this token can manage tokens and has full cache access.
  - Must be at least 32 characters — the server refuses to start otherwise. Generate one with
    `openssl rand -hex 32`. Unlike tokens issued by the admin API, this value is chosen by you,
    so it is the only credential in the system that can be weak enough to guess.

### Optional

- `PORT` (default: `3000`)

- `TOKENS_DB_PATH` (default: `./data/nx-cache-server-tokens.sqlite`)
  - Filesystem path to the SQLite database that stores cache access tokens.
  - Must not be empty. SQLite would treat an empty path as a throwaway temporary database, so
    every token would silently disappear on restart while reads and writes appeared to work.
  - Tip: in production, mount/persist the `./data` directory (or set this to a persistent volume path).

- `MAX_UPLOAD_BYTES` (default: `524288000` / 500 MiB)
  - Safety limit for `PUT /v1/cache/:hash` uploads. Also raises Bun's own request body cap,
    which otherwise defaults to 128 MiB and would reject larger uploads with an empty `413`.

### Storage (filesystem – default)

If `STORAGE_STRATEGY` is not set (or is anything other than `s3`), the server stores cache entries on disk.

- `CACHE_DIR` (default: `./cache`)

### Storage (S3)

Set `STORAGE_STRATEGY=s3` to use S3-compatible object storage.

Required:

- `S3_REGION`
- `S3_BUCKET`
- `S3_ACCESS_KEY_ID`
- `S3_SECRET_ACCESS_KEY`

Optional:

- `S3_ENDPOINT`
  - Useful for MinIO / other S3-compatible providers.

> [!IMPORTANT]
> The filesystem strategy commits uploads create-only, so concurrent `PUT`s of the same hash
> cannot overwrite each other — exactly one wins and the rest get `409`. The S3 strategy
> **cannot** enforce this: Bun's S3 client exposes no conditional write, so simultaneous
> uploads of one hash end in last-writer-wins. Enable object versioning or an object-lock
> retention rule on the bucket if you need that guarantee enforced by storage.

Example:

```sh
export STORAGE_STRATEGY=s3
export S3_REGION=us-east-1
export S3_BUCKET=nx-cache
export S3_ACCESS_KEY_ID=...
export S3_SECRET_ACCESS_KEY=...
# Optional (MinIO, etc.)
export S3_ENDPOINT="http://localhost:9000"
```

## API

### Cache endpoints (used by Nx)

- `GET /v1/cache/:hash`
  - Auth: `Authorization: Bearer <token>` (`readonly` or `full`)
  - Responses:
    - `200` with `application/octet-stream`
    - `404` when the entry is missing
    - `403` when the token can’t read
    - `429` when the caller is throttled (see [Security](#security))

- `PUT /v1/cache/:hash`
  - Auth: `Authorization: Bearer <token>` (**full** only)
  - Requires a valid `Content-Length` header
  - Responses:
    - `200` on success
    - `409` if the entry already exists (no overwrites), including when a concurrent upload of
      the same hash commits first
    - `400` if `Content-Length` is missing/invalid or the hash is invalid
    - `403` when the token can’t write
    - `413` when the upload exceeds `MAX_UPLOAD_BYTES`
    - `429` when the caller is throttled (see [Security](#security))

### Admin endpoints

All admin endpoints require:

- `Authorization: Bearer <ADMIN_TOKEN>`

They return `429` when the caller is throttled (see [Security](#security)).

Endpoints:

- `GET /v1/admin/tokens` – list tokens (`id` and `permission`; token values are stored only as SHA-256 hashes)
- `POST /v1/admin/tokens` – create a token
  - body: `{ "id": string, "permission": "readonly" | "full" }`
  - the response contains the token value — the only time it is shown
- `DELETE /v1/admin/tokens/:id` – delete by token id

### Other endpoints

- `GET /health` – unauthenticated liveness probe, returns `200 ok` (used by the Docker `HEALTHCHECK`)

## Security

### Run it behind TLS

Tokens are sent as plaintext `Authorization: Bearer` headers. The server speaks HTTP only, so
terminate TLS in front of it and never expose it directly on an untrusted network. The
`http://` URLs in this README are for local development.

### A `full` token is code execution on every consumer

Nothing binds uploaded bytes to the `:hash` they are stored under, and nothing can: an Nx hash
identifies a _task_, not its content, so the server has no way to verify what it is given.
Anyone holding a `full` token can therefore place arbitrary content under any hash, and every
Nx client that later hits that hash will unpack it as trusted build output and may execute it.

Treat `full` tokens accordingly:

- Issue **`readonly`** tokens to developer machines. They are the many, and they only need reads.
- Restrict **`full`** to CI jobs that actually populate the cache, and scope them per pipeline so
  one can be revoked without disrupting the rest.
- Revoke with `DELETE /v1/admin/tokens/:id` as soon as a token is suspected. Entries written
  before revocation stay in the cache — clear the affected hashes too.

Uploads are also immutable: an existing entry is never overwritten (`409`), which limits a
compromised token to poisoning hashes that are not cached yet. See the note under
[Storage (S3)](#storage-s3) for the one case where storage cannot enforce this.

### Failed-authentication throttling

Repeated failures to authenticate from one client address are throttled — 10 failures in 60
seconds yields `429` with a `Retry-After` header until the window passes.

Two deliberate limits on this behaviour:

- Only _unauthenticated_ requests are blocked. A caller presenting a valid token is always
  served, so one guesser cannot lock out a CI fleet sharing an egress IP.
- Only authentication failures count. A valid token that merely lacks the required permission
  (a `readonly` token attempting `PUT`) is a `403` and is never throttled.

This is an anti-brute-force control for `ADMIN_TOKEN`, not a DoS shield — put a real rate
limiter in your reverse proxy if you need one. Tokens issued by the admin API carry 256 bits of
entropy and are not brute-forceable regardless.

## Development

Run tests:

```sh
bun test
```

Format / lint:

```sh
bun run format
bun run lint
```
