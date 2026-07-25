import { describe, expect, it, beforeAll, mock } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TokenInfo, TokenRecord } from '../src/token/token-interfaces';

let baseUrl: string;
// Must satisfy the server's minimum admin token length, or startup exits the test run.
const adminToken = Bun.env.ADMIN_TOKEN ?? `e2e-admin-token-${randomUUID()}`;

mock.module('../src/logger', () => ({ logger: console }));

const requestWithAuth = (path: string, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${adminToken}`);
  }
  return fetch(`${baseUrl}${path}`, { ...init, headers });
};

describe('token management e2e', () => {
  beforeAll(async () => {
    const tmpBase = join(tmpdir(), `nx-cache-e2e-${randomUUID()}`);
    await fs.mkdir(tmpBase, { recursive: true });
    Bun.env.CACHE_DIR = join(tmpBase, 'cache');
    Bun.env.TOKENS_DB_PATH = join(tmpBase, 'tokens.sqlite');
    Bun.env.ADMIN_TOKEN = adminToken;
    Bun.env.PORT = '4010';

    await import('../src/main');
    baseUrl = `http://localhost:4010`;
  });

  it('lists empty, adds token, lists it, deletes by id, and lists empty again', async () => {
    // Initial list should be empty
    const listEmpty = await requestWithAuth('/v1/admin/tokens');
    expect(listEmpty.status).toBe(200);
    const initial = await listEmpty.json();
    expect(initial).toEqual({ tokens: [] });

    // Add token
    const tokenId = `token-${randomUUID()}`;
    const addRes = await requestWithAuth('/v1/admin/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ id: tokenId, permission: 'readonly' }),
    });
    expect(addRes.status).toBe(200);
    const added = (await addRes.json()) as TokenRecord;
    expect(added.id).toBe(tokenId);
    expect(added.permission).toBe('readonly');
    expect(typeof added.value).toBe('string');

    // The created token authenticates cache reads
    const cacheRes = await fetch(`${baseUrl}/v1/cache/e2e-missing-hash`, {
      headers: { Authorization: `Bearer ${added.value}` },
    });
    expect(cacheRes.status).toBe(404);

    // List contains id and permission, but never a token value
    const listAfterAdd = await requestWithAuth('/v1/admin/tokens');
    expect(listAfterAdd.status).toBe(200);
    const afterAdd = (await listAfterAdd.json()) as { tokens: TokenInfo[] };
    expect(afterAdd.tokens).toEqual([{ id: tokenId, permission: 'readonly' }]);

    // Delete token by id
    const delRes = await requestWithAuth(`/v1/admin/tokens/${encodeURIComponent(tokenId)}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(204);

    // List should be empty again
    const listAfterDelete = await requestWithAuth('/v1/admin/tokens');
    expect(listAfterDelete.status).toBe(200);
    const finalList = await listAfterDelete.json();
    expect(finalList).toEqual({ tokens: [] });
  });
});
