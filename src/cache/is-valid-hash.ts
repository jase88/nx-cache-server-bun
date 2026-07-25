// No dots: rejects path segments like '.' and '..' and avoids clashing with '*.tmp' upload files.
export function isValidHash(hash: string | undefined) {
  return typeof hash === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(hash);
}
