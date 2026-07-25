import { join } from 'node:path';
import { CacheStorageStrategy } from './storage-strategy.interface';
import { link, mkdir, rm } from 'node:fs/promises';
import { CacheEntryExistsError } from '../cache-entry-exists-error';

export class FileSystemStrategy implements CacheStorageStrategy {
  constructor(public readonly cacheDir: string) {}

  private getPath(hash: string) {
    return join(this.cacheDir, hash);
  }

  // Unique per upload so concurrent PUTs of the same hash never interleave writes into one file.
  private getTempPath(hash: string) {
    return join(this.cacheDir, `${hash}.${crypto.randomUUID()}.tmp`);
  }

  async exists(hash: string): Promise<boolean> {
    return Bun.file(this.getPath(hash)).exists();
  }

  async getStream(hash: string): Promise<ReadableStream> {
    const file = Bun.file(this.getPath(hash));
    return file.stream();
  }

  async getSize(hash: string): Promise<number> {
    const file = Bun.file(this.getPath(hash));
    if (!(await file.exists())) return 0;
    return file.size;
  }

  async writeStream(hash: string, stream: ReadableStream<Uint8Array>): Promise<void> {
    await mkdir(this.cacheDir, { recursive: true });

    const finalPath = this.getPath(hash);
    const tempPath = this.getTempPath(hash);

    const writer = Bun.file(tempPath).writer();
    try {
      for await (const chunk of stream) {
        writer.write(chunk);
      }
      await writer.end();
      await this.commit(tempPath, finalPath);
    } catch (error) {
      try {
        await writer.end();
      } catch {}
      throw error;
    } finally {
      // The temp name is always disposable: on success commit() created a second
      // hard link to the same inode, on failure the partial upload must not linger.
      try {
        await rm(tempPath, { force: true });
      } catch {}
    }
  }

  // link() fails with EEXIST rather than clobbering, unlike rename(). That keeps the
  // "no overwrites" guarantee intact when concurrent PUTs of one hash both pass the
  // exists() pre-check — the loser gets a 409 instead of silently replacing the entry.
  private async commit(tempPath: string, finalPath: string) {
    try {
      await link(tempPath, finalPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new CacheEntryExistsError();
      }
      throw error;
    }
  }
}
