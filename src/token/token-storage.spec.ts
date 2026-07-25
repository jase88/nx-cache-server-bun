import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { Database } from 'bun:sqlite';
import { hashTokenValue, TokenStorage } from './token-storage';

const makeDbPath = async () => {
  const dir = join(tmpdir(), `nx-cache-token-db-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  return join(dir, 'tokens.sqlite');
};

describe('TokenStorage', () => {
  // An empty path makes bun:sqlite open a throwaway temp db, so tokens would silently
  // disappear on restart while every read and write appears to succeed.
  it.each(['', '   '])('rejects the empty database path %p', (dbPath) => {
    expect(() => new TokenStorage(dbPath)).toThrow('requires a non-empty database path');
  });

  it('creates and uses the sqlite db at the provided path', async () => {
    const dbPath = await makeDbPath();

    const storage = new TokenStorage(dbPath);
    const token = { id: 't1', value: 'value-1', permission: 'readonly' as const };

    const addRes = storage.addToken(token);
    expect(addRes).toEqual({ result: true, error: null });

    const found = storage.findToken(token.value);
    expect(found).toEqual({ id: 't1', permission: 'readonly' });

    const stat = await fs.stat(dbPath);
    expect(stat.isFile()).toBe(true);
  });

  it('persists only the hash of the token value, never the plaintext', async () => {
    const dbPath = await makeDbPath();

    const storage = new TokenStorage(dbPath);
    const token = { id: 't1', value: 'super-secret-value', permission: 'full' as const };
    storage.addToken(token);

    const db = new Database(dbPath, { readonly: true });
    const row = db.query<{ value_hash: string }, []>('SELECT value_hash FROM tokens').get()!;
    expect(row.value_hash).toBe(hashTokenValue(token.value));
    expect(row.value_hash).not.toBe(token.value);
  });

  it('lists tokens without values and removes by id', async () => {
    const dbPath = await makeDbPath();

    const storage = new TokenStorage(dbPath);
    storage.addToken({ id: 'b', value: 'v-b', permission: 'full' });
    storage.addToken({ id: 'a', value: 'v-a', permission: 'readonly' });

    expect(storage.listTokens()).toEqual([
      { id: 'a', permission: 'readonly' },
      { id: 'b', permission: 'full' },
    ]);

    expect(storage.removeTokenById('a')).toEqual({ result: true, error: null });
    expect(storage.removeTokenById('a')).toEqual({ result: false, error: null });
    expect(storage.listTokens()).toEqual([{ id: 'b', permission: 'full' }]);
  });
});
