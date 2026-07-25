import { S3Options } from 'bun';
import { CacheStorageStrategy } from './storage-strategy.interface';

export class S3Strategy implements CacheStorageStrategy {
  readonly #client: Bun.S3Client;

  constructor(options: S3Options) {
    this.#client = new Bun.S3Client(options);
  }

  async exists(hash: string): Promise<boolean> {
    return this.#client.exists(hash);
  }

  async getStream(hash: string): Promise<ReadableStream> {
    const ref = this.#client.file(hash);
    return ref.stream();
  }

  async getSize(hash: string): Promise<number> {
    return this.#client.size(hash);
  }

  // NOTE: unlike the filesystem strategy, this commit is NOT create-only. Bun's S3
  // client exposes no conditional write (If-None-Match: *), so two concurrent PUTs of
  // one hash that both pass the exists() pre-check end in last-writer-wins. Enable
  // object versioning or an object-lock retention rule on the bucket if you need the
  // "no overwrites" guarantee enforced by storage. See README (Storage (S3)).
  async writeStream(hash: string, stream: ReadableStream<Uint8Array>): Promise<void> {
    const file = this.#client.file(hash);
    const writer = file.writer({ retry: 3, queueSize: 10, partSize: 5 * 1024 * 1024 });

    try {
      for await (const chunk of stream) {
        writer.write(chunk);
        await writer.flush();
      }
      await writer.end();
    } catch (error) {
      // end(error) aborts the multipart upload instead of committing a partial object,
      // which would poison the cache entry forever (writes reject with 409 once it exists).
      try {
        await writer.end(error instanceof Error ? error : new Error(String(error)));
      } catch {}
      throw error;
    }
  }
}
