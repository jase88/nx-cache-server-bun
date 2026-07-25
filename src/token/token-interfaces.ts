export type TokenPermission = 'readonly' | 'full';

export interface TokenRecord {
  id: string;
  value: string;
  permission: TokenPermission;
}

/** What the store can return about a token — the plaintext value is never persisted. */
export interface TokenInfo {
  id: string;
  permission: TokenPermission;
}
