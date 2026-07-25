export interface CacheStorageStrategy {
  exists(hash: string): Promise<boolean>;
  // assumes existence check has been done beforehand
  getStream(hash: string): Promise<ReadableStream>;
  getSize(hash: string): Promise<number>;
  // Commits create-only where the backend can do so atomically, throwing
  // CacheEntryExistsError instead of overwriting. Callers must treat that error as a
  // 409 rather than a failure, because a racing PUT can win between exists() and here.
  writeStream(hash: string, stream: ReadableStream<Uint8Array>): Promise<void>;
}
