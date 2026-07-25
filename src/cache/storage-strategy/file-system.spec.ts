import { afterEach, describe, expect, it } from 'bun:test';
import { FileSystemStrategy } from './file-system';
import { CacheEntryExistsError } from '../cache-entry-exists-error';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readdir, rm } from 'node:fs/promises';

describe('FileSystemStrategy', () => {
  const cacheDirs: string[] = [];

  const makeStrategy = () => {
    const cacheDir = join(tmpdir(), `nx-cache-fs-${randomUUID()}`);
    cacheDirs.push(cacheDir);
    return new FileSystemStrategy(cacheDir);
  };

  const streamOf = (value: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(value));
        controller.close();
      },
    });

  afterEach(async () => {
    await Promise.all(cacheDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('writes and reads back an entry', async () => {
    const strategy = makeStrategy();

    await strategy.writeStream('hash-a', streamOf('payload'));

    expect(await strategy.exists('hash-a')).toBe(true);
    expect(await strategy.getSize('hash-a')).toBe(7);
    expect(await new Response(await strategy.getStream('hash-a')).text()).toBe('payload');
  });

  it('refuses to overwrite an existing entry', async () => {
    const strategy = makeStrategy();
    await strategy.writeStream('hash-a', streamOf('first'));

    await expect(strategy.writeStream('hash-a', streamOf('second'))).rejects.toBeInstanceOf(
      CacheEntryExistsError,
    );
    expect(await new Response(await strategy.getStream('hash-a')).text()).toBe('first');
  });

  it('keeps exactly one winner when concurrent writes race the same hash', async () => {
    const strategy = makeStrategy();

    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'd'].map((value) => strategy.writeStream('hash-race', streamOf(value))),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const result of results.filter((r) => r.status === 'rejected')) {
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(CacheEntryExistsError);
    }

    // The surviving content must be one whole payload, never a mix of the racing writes.
    expect(['a', 'b', 'c', 'd']).toContain(
      await new Response(await strategy.getStream('hash-race')).text(),
    );
  });

  it('leaves no temp files behind after a successful write', async () => {
    const strategy = makeStrategy();

    await strategy.writeStream('hash-a', streamOf('payload'));

    expect(await readdir(strategy.cacheDir)).toEqual(['hash-a']);
  });

  it('leaves no temp files behind after a failed write', async () => {
    const strategy = makeStrategy();
    const bodyError = new Error('body read failed');
    const failing = new ReadableStream<Uint8Array>({
      pull() {
        throw bodyError;
      },
    });

    await expect(strategy.writeStream('hash-a', failing)).rejects.toThrow(bodyError);

    expect(await readdir(strategy.cacheDir)).toEqual([]);
    expect(await strategy.exists('hash-a')).toBe(false);
  });

  it('reports size 0 for a missing entry', async () => {
    const strategy = makeStrategy();

    expect(await strategy.exists('missing')).toBe(false);
    expect(await strategy.getSize('missing')).toBe(0);
  });
});
