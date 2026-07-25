import { TokenStorage } from './token/token-storage';
import { getCache } from './cache/get-cache';
import { CacheFile } from './cache/cache-file.interface';
import { writeCache } from './cache/write-cache';
import { TokenPermission } from './token/token-interfaces';
import { addToken } from './token/add-token';
import { deleteToken } from './token/delete-token';
import { createCacheStorage } from './cache/create-cache-storage';
import { listTokens } from './token/list-tokens';
import { logger } from './logger';
import { internalServerError, notFoundError, tooManyRequests } from './responses';
import { isValidHash } from './cache/is-valid-hash';
import { timingSafeEqual } from 'node:crypto';
import { AuthThrottle } from './auth-throttle';
import { authenticate } from './authenticate';

// The admin token grants token management plus full cache access, so a guessable value
// is a full compromise. 32 chars is the length of `openssl rand -hex 16`.
const MIN_ADMIN_TOKEN_LENGTH = 32;

const ADMIN_TOKEN = Bun.env.ADMIN_TOKEN;
const PORT = Number(Bun.env.PORT ?? '3000');
const TOKENS_DB_PATH = Bun.env.TOKENS_DB_PATH;
const MAX_UPLOAD_BYTES = Number(Bun.env.MAX_UPLOAD_BYTES ?? '524288000');

if (isNaN(PORT) || PORT <= 0 || PORT >= 65536) {
  logger.error('Error: PORT environment variable must be a valid port number.');
  process.exit(1);
}

if (!Number.isSafeInteger(MAX_UPLOAD_BYTES) || MAX_UPLOAD_BYTES <= 0) {
  logger.error('Error: MAX_UPLOAD_BYTES environment variable must be a positive integer.');
  process.exit(1);
}

if (!ADMIN_TOKEN) {
  logger.error('Error: ADMIN_TOKEN environment variable must be set.');
  process.exit(1);
}

if (ADMIN_TOKEN.length < MIN_ADMIN_TOKEN_LENGTH) {
  logger.error(
    `Error: ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters. Generate one with: openssl rand -hex 32`,
  );
  process.exit(1);
}

// An empty value would make bun:sqlite open a throwaway temp database, silently losing
// every token on restart, so it must not fall through to the default.
if (TOKENS_DB_PATH !== undefined && TOKENS_DB_PATH.trim() === '') {
  logger.error('Error: TOKENS_DB_PATH must not be empty.');
  process.exit(1);
}

const storage = createCacheStorage(Bun.env);
const tokenStorage = new TokenStorage(TOKENS_DB_PATH);
const authThrottle = new AuthThrottle();

const getCacheFile = (hash: string): CacheFile => ({
  valid: () => isValidHash(hash),
  exists: () => storage.exists(hash),
  stream: () => storage.getStream(hash),
  size: () => storage.getSize(hash),
  writeStream: (stream: ReadableStream<Uint8Array>) => storage.writeStream(hash, stream),
});

// Compare SHA-256 digests so the comparison is constant-time regardless of token length.
const sha256 = (value: string) => new Bun.CryptoHasher('sha256').update(value).digest();
const adminTokenDigest = sha256(ADMIN_TOKEN);
const isAdmin = (token: string) => timingSafeEqual(sha256(token), adminTokenDigest);

function getAuthToken(headers: Request['headers']): string {
  const header = headers.get('Authorization');
  if (!header) return '';

  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) return '';

  return (m[1] ?? '').trim();
}

const getTokenPermission = (headers: Headers): TokenPermission | null => {
  const tokenValue = getAuthToken(headers);
  if (!tokenValue) {
    return null;
  }
  if (isAdmin(tokenValue)) {
    return 'full';
  }
  return tokenStorage.findToken(tokenValue)?.permission ?? null;
};

// Structural rather than Bun.Server, which needs a WebSocketData type argument we never use.
type RequestAddressLookup = { requestIP: (request: Request) => Bun.SocketAddress | null };

const clientAddress = (request: Request, server: RequestAddressLookup): string =>
  server.requestIP(request)?.address ?? 'unknown';

const throttled = () =>
  tooManyRequests('Too many failed authentication attempts', authThrottle.retryAfterSeconds);

const authenticateToken = (request: Request, server: RequestAddressLookup) =>
  authenticate({
    throttle: authThrottle,
    client: clientAddress(request, server),
    resolve: () => getTokenPermission(request.headers),
    isAuthenticated: (permission) => permission !== null,
  });

const authenticateAdmin = (request: Request, server: RequestAddressLookup) =>
  authenticate({
    throttle: authThrottle,
    client: clientAddress(request, server),
    resolve: () => isAdmin(getAuthToken(request.headers)),
    isAuthenticated: (hasAdminRights) => hasAdminRights,
  });

const server = Bun.serve({
  port: PORT,
  // Without this, Bun's 128MB default silently caps uploads below MAX_UPLOAD_BYTES and
  // rejects them with a bodyless 413 that never reaches writeCache.
  maxRequestBodySize: MAX_UPLOAD_BYTES,
  routes: {
    '/v1/cache/:hash': {
      GET: (request, server) => {
        const { blocked, result: tokenPermission } = authenticateToken(request, server);
        if (blocked) return throttled();

        return getCache(getCacheFile(request.params.hash), tokenPermission);
      },
      PUT: (request, server) => {
        const { blocked, result: tokenPermission } = authenticateToken(request, server);
        if (blocked) return throttled();

        return writeCache(
          getCacheFile(request.params.hash),
          tokenPermission,
          request.body,
          request.headers.get('Content-Length') ?? '',
          MAX_UPLOAD_BYTES,
        );
      },
    },
    '/health': {
      GET: () => new Response('ok', { headers: { 'Content-Type': 'text/plain' } }),
    },
    '/v1/admin/tokens/:id': {
      DELETE: (request, server) => {
        const { blocked, result: hasAdminRights } = authenticateAdmin(request, server);
        if (blocked) return throttled();

        return deleteToken(hasAdminRights ?? false, tokenStorage, request.params.id);
      },
    },
    '/v1/admin/tokens': {
      GET: (request, server) => {
        const { blocked, result: hasAdminRights } = authenticateAdmin(request, server);
        if (blocked) return throttled();

        return listTokens(hasAdminRights ?? false, tokenStorage);
      },
      POST: (request, server) => {
        const { blocked, result: hasAdminRights } = authenticateAdmin(request, server);
        if (blocked) return throttled();

        return addToken(hasAdminRights ?? false, tokenStorage, request.json.bind(request));
      },
    },
  },
  fetch() {
    return notFoundError('');
  },
  error(error) {
    logger.error(error);
    return internalServerError('Internal Server Error');
  },
});

logger.info(`Server running at ${server.url}`);
