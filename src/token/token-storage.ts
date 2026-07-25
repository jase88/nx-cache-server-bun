import { Database, SQLiteError } from 'bun:sqlite';
import { TokenInfo, TokenRecord } from './token-interfaces';
import { logger } from '../logger';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DatabaseOperation<DatabaseError> =
  | { result: boolean; error: null }
  | { result: false; error: DatabaseError };

type UnknownError = 'unknownError';
type AddTokenError = 'tokenIdAlreadyExists' | 'tokenValueAlreadyExists' | UnknownError;

// Tokens are 256-bit random values, so an unsalted fast hash is safe here;
// hashing keeps a leaked database from exposing usable tokens.
export const hashTokenValue = (value: string): string =>
  new Bun.CryptoHasher('sha256').update(value).digest('hex');

export class TokenStorage {
  readonly #db: Database;

  constructor(dbPath: string = './data/nx-cache-server-tokens.sqlite') {
    // bun:sqlite treats '' as a private temporary database: writes succeed and reads work,
    // so a misconfigured path looks healthy while every token vanishes on restart.
    if (dbPath.trim() === '') {
      throw new Error('TokenStorage requires a non-empty database path');
    }

    mkdirSync(dirname(dbPath), { recursive: true });

    this.#db = new Database(dbPath, { create: true, strict: true });

    this.#db.run(`
      CREATE TABLE IF NOT EXISTS tokens (
        id TEXT NOT NULL UNIQUE,
        value_hash TEXT PRIMARY KEY,
        permission TEXT NOT NULL CHECK (permission IN ('readonly', 'full'))
      );
    `);
  }

  #getAddTokenError({ code, message }: SQLiteError): AddTokenError {
    let error: AddTokenError = 'unknownError';

    if (code === 'SQLITE_CONSTRAINT_UNIQUE') {
      if (message.includes('tokens.id')) {
        error = 'tokenIdAlreadyExists';
      }
      if (message.includes('tokens.value_hash')) {
        error = 'tokenValueAlreadyExists';
      }
    }
    return error;
  }

  addToken({ id, value, permission }: TokenRecord): DatabaseOperation<AddTokenError> {
    const insertStatement = this.#db.query(
      'INSERT INTO tokens (id, value_hash, permission) VALUES ($id, $valueHash, $permission)',
    );

    try {
      insertStatement.run({ id, valueHash: hashTokenValue(value), permission });
      return { result: true, error: null };
    } catch (exception: unknown) {
      logger.error(exception);
      return { result: false, error: this.#getAddTokenError(exception as SQLiteError) };
    }
  }

  removeTokenById(id: string): DatabaseOperation<UnknownError> {
    const deleteStatement = this.#db.query('DELETE FROM tokens WHERE id = $id');

    try {
      const deleted = deleteStatement.run({ id });
      return { result: deleted.changes > 0, error: null };
    } catch (error) {
      logger.error(error);
      return { result: false, error: 'unknownError' };
    }
  }

  listTokens(): TokenInfo[] {
    const selectStatement = this.#db.query<TokenInfo, []>(
      'SELECT id, permission FROM tokens ORDER BY id ASC',
    );

    try {
      return selectStatement.all() ?? [];
    } catch (error) {
      logger.error(error);
      return [];
    }
  }

  findToken(value: string): TokenInfo | null {
    const selectStatement = this.#db.query<TokenInfo, { valueHash: string }>(
      'SELECT id, permission FROM tokens WHERE value_hash = $valueHash LIMIT 1',
    );

    try {
      return selectStatement.get({ valueHash: hashTokenValue(value) }) ?? null;
    } catch (error) {
      logger.error(error);
      return null;
    }
  }
}
