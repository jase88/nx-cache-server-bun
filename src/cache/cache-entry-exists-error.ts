// Thrown when a storage strategy discovers at commit time that the entry already
// exists. The exists() pre-check cannot be trusted on its own: concurrent PUTs of
// the same hash both pass it, so the commit itself has to be create-only.
export class CacheEntryExistsError extends Error {}
