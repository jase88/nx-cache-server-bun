import { describe, expect, it } from 'bun:test';
import { isValidHash } from './is-valid-hash';

describe('isValidHash', () => {
  it('accepts typical nx hashes', () => {
    expect(isValidHash('17026479023455726458')).toBe(true);
    expect(isValidHash('abcDEF0123456789')).toBe(true);
    expect(isValidHash('with-dash_and_underscore')).toBe(true);
  });

  it('rejects path traversal segments', () => {
    expect(isValidHash('.')).toBe(false);
    expect(isValidHash('..')).toBe(false);
    expect(isValidHash('../etc')).toBe(false);
  });

  it('rejects dots to avoid clashing with temp upload files', () => {
    expect(isValidHash('foo.tmp')).toBe(false);
    expect(isValidHash('a.b')).toBe(false);
  });

  it('rejects empty, missing and separator-containing values', () => {
    expect(isValidHash(undefined)).toBe(false);
    expect(isValidHash('')).toBe(false);
    expect(isValidHash('a/b')).toBe(false);
    expect(isValidHash('a\\b')).toBe(false);
  });

  it('rejects hashes longer than 128 characters', () => {
    expect(isValidHash('a'.repeat(128))).toBe(true);
    expect(isValidHash('a'.repeat(129))).toBe(false);
  });
});
