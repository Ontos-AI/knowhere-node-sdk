import type { ReadableStreamReadResult } from 'node:stream/web';
import { createHash } from 'crypto';
import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import {
  ZipReader,
  ZipWriter,
  TextReader,
  Uint8ArrayWriter,
  configure,
  type FileEntry,
} from '@zip.js/zip.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Knowledge } from '../../knowledge/knowledge.js';
import type { KnowledgeSyncParsedDocumentResponse } from '../../knowledge/types.js';
import type { Knowhere } from '../../client.js';
import type {
  ParsedDocumentObject,
  ParsedDocumentObjectHead,
  ParsedDocumentStorage,
  ParsedDocumentStorageLimits,
  ParsedDocumentSyncProgress,
  ParsedDocumentWriteObjectStreamParams,
  ParsedDocumentWriteObjectResult,
} from '../../types/storage.js';
import { syncRemoteResultArchive } from '../streamed-parsed-document-sync.js';

interface Fixture {
  readonly archive: Uint8Array;
  readonly storage: ParsedDocumentStorage;
  readonly objects: Map<string, Uint8Array>;
  readonly progress: ParsedDocumentSyncProgress[];
  readonly started: string[];
  readonly finished: string[];
  readonly lengths: Map<string, number | undefined>;
  readonly fetch: ReturnType<typeof vi.fn>;
  readonly sync: (
    limits?: ParsedDocumentStorageLimits,
    signal?: AbortSignal,
  ) => Promise<KnowledgeSyncParsedDocumentResponse>;
  readonly getPeak: () => number;
}

async function createFixture(
  options: {
    readonly archive?: Uint8Array;
    readonly entropyBytes?: number;
    readonly fileCount?: number;
    readonly largeEntries?: boolean;
    readonly sequential?: boolean;
    readonly originSequential?: boolean;
    readonly cache?: boolean;
    readonly failPath?: string;
    readonly wrapErrors?: boolean;
    readonly onStart?: (path: string) => void;
    readonly delays?: Readonly<Record<string, number>>;
    readonly duplicateEntry?: 'identical' | 'conflicting';
  } = {},
): Promise<Fixture> {
  const zip: JSZip = new JSZip();
  zip.file('manifest.json', '{"job_id":"job"}');
  zip.file('chunks.json', '[]');
  for (let index: number = 0; index < (options.fileCount ?? 8); index += 1)
    zip.file(
      `file-${index}.txt`,
      options.entropyBytes
        ? randomBytes(options.entropyBytes)
        : options.largeEntries
          ? `body-${index}`.repeat(262144)
          : `body-${index}`,
    );
  if (options.duplicateEntry) {
    zip.file('images/first.png', 'original-image');
    zip.file(
      'images/other.png',
      options.duplicateEntry === 'identical' ? 'original-image' : 'modified-image',
    );
  }
  const archive: Uint8Array =
    options.archive ??
    (await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
    }));
  if (options.duplicateEntry) {
    const buffer: Buffer = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
    const originalName: Buffer = Buffer.from('images/other.png');
    const repeatedName: Buffer = Buffer.from('images/first.png');
    for (
      let offset: number = buffer.indexOf(originalName);
      offset !== -1;
      offset = buffer.indexOf(originalName, offset + repeatedName.length)
    )
      buffer.set(repeatedName, offset);
  }
  const fetchMock: ReturnType<typeof vi.fn> = vi.fn(
    (input: unknown, init?: RequestInit): Promise<Response> => {
      const range: string | null = new Headers(init?.headers).get('range');
      const isSequentialOrigin: boolean =
        options.originSequential === true &&
        typeof input === 'string' &&
        input.startsWith('https://archive.example/');
      const match: RegExpExecArray | null =
        range && !options.sequential && !isSequentialOrigin
          ? /^bytes=(\d*)-(\d*)$/.exec(range)
          : null;
      const start: number = match?.[1] ? Number(match[1]) : 0;
      const end: number = match?.[2]
        ? Math.min(Number(match[2]), archive.length - 1)
        : archive.length - 1;
      return Promise.resolve(
        new Response(archive.slice(start, end + 1), {
          status: match ? 206 : 200,
          headers: {
            etag: '"archive"',
            'content-length': String(end - start + 1),
            ...(match ? { 'content-range': `bytes ${start}-${end}/${archive.length}` } : {}),
          },
        }),
      );
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  const objects: Map<string, Uint8Array> = new Map();
  const progress: ParsedDocumentSyncProgress[] = [];
  const started: string[] = [];
  const finished: string[] = [];
  const lengths: Map<string, number | undefined> = new Map();
  let active: number = 0;
  let peak: number = 0;
  const storage: ParsedDocumentStorage = {
    readObject(params): Promise<ParsedDocumentObject | null> {
      const body: Uint8Array | undefined = objects.get(params.path);
      return Promise.resolve(body ? { ...params, body } : null);
    },
    writeObject(params) {
      objects.set(params.path, params.body);
      return Promise.resolve(params);
    },
    async writeObjectStream(params: ParsedDocumentWriteObjectStreamParams) {
      started.push(params.path);
      options.onStart?.(params.path);
      lengths.set(
        params.path,
        'contentLength' in params ? Number(params.contentLength) : undefined,
      );
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise<void>((resolve) =>
          setTimeout(resolve, options.delays?.[params.path] ?? 2),
        );
        if (params.path === options.failPath) throw new Error(`write failed: ${params.path}`);
        const parts: Uint8Array[] = [];
        for await (const part of params.body) {
          params.signal?.throwIfAborted();
          parts.push(part);
        }
        objects.set(params.path, Buffer.concat(parts));
        finished.push(params.path);
        return { ...params, entityTag: '"archive"' };
      } catch (error) {
        if (options.wrapErrors) throw new Error('Storage adapter write failed', { cause: error });
        throw error;
      } finally {
        active -= 1;
      }
    },
    readSyncProgress: () => Promise.resolve(progress.at(-1) ?? null),
    writeSyncProgress: (value) => {
      progress.push(value);
      return Promise.resolve();
    },
  };
  if (options.cache) {
    storage.headObject = (params): Promise<ParsedDocumentObjectHead | null> => {
      const body: Uint8Array | undefined = objects.get(params.path);
      return Promise.resolve(
        body ? { ...params, contentLength: body.length, entityTag: '"archive"' } : null,
      );
    };
    storage.getObjectUrl = (): Promise<string | null> =>
      Promise.resolve('https://cache.example/result.zip');
  }
  return {
    archive,
    storage,
    objects,
    progress,
    started,
    finished,
    lengths,
    fetch: fetchMock,
    getPeak: (): number => peak,
    sync: (limits, signal): Promise<KnowledgeSyncParsedDocumentResponse> =>
      syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage,
        limits,
        signal,
      }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function readCancellationReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new Error('Fixture transfer cancelled');
}

function createSegmentDeadline(): AbortController {
  const controller: AbortController = new AbortController();
  const createTimeout: typeof AbortSignal.timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(
    (milliseconds: number): AbortSignal =>
      milliseconds === 60_000 ? controller.signal : createTimeout(milliseconds),
  );
  return controller;
}

function synchronizePinned(
  fixture: Fixture,
  signal?: AbortSignal,
): Promise<KnowledgeSyncParsedDocumentResponse> {
  const resultUrl: string = 'https://archive.example/result.zip';
  return syncRemoteResultArchive({
    documentId: 'document',
    revisionKey: 'snapshot',
    jobId: 'job',
    resultUrl,
    storage: fixture.storage,
    signal,
    retainResultArchive: true,
    limits: { archiveSyncDeadlineMs: 60_000 },
    snapshot: {
      snapshotId: 'snapshot',
      stage: 'final',
      documentId: 'document',
      jobId: 'job',
      jobResultId: 'result',
      resultUrl,
      resultUrlExpiresAt: new Date('2030-01-01'),
      checksum: createHash('sha256').update(fixture.archive).digest('hex'),
    },
  });
}

describe('verification from a Range directory', () => {
  it('resumes a complete prefix and retains the verified ZIP without a disk spool', async () => {
    const spool = vi
      .spyOn(await import('../sequential-parsed-document-archive.js'), 'openSequentialArchive')
      .mockRejectedValue(Object.assign(new Error('No scratch space'), { code: 'ENOSPC' }));
    const fixture: Fixture = await createFixture({ entropyBytes: 1_200_000, fileCount: 2 });
    await expect(synchronizePinned(fixture)).resolves.toMatchObject({ completed: true });
    const progress: ParsedDocumentSyncProgress = fixture.progress.at(-1)!;
    fixture.progress.push({ ...progress, status: 'running' });
    fixture.objects.delete('.knowhere-sdk/commit.json');
    fixture.objects.delete('result.zip');
    fixture.started.length = 0;
    await expect(synchronizePinned(fixture)).resolves.toMatchObject({
      completed: true,
      archiveRetention: { outcome: 'stored', bytesRead: fixture.archive.byteLength },
    });
    expect(fixture.started).toEqual(['result.zip']);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(true);
    expect(Buffer.compare(fixture.objects.get('result.zip')!, fixture.archive)).toBe(0);
    expect(spool).not.toHaveBeenCalled();
  });

  it('reports the segment deadline during optional retention without invalidating the commit', async () => {
    const deadline: AbortController = createSegmentDeadline();
    const fixture: Fixture = await createFixture({
      onStart: (path: string): void => {
        if (path === 'result.zip') {
          deadline.abort(new DOMException('private', 'TimeoutError'));
          deadline.signal.throwIfAborted();
        }
      },
    });
    const result: KnowledgeSyncParsedDocumentResponse = await synchronizePinned(fixture);
    expect(result).toMatchObject({
      completed: true,
      archiveRetention: { outcome: 'segment_deadline', stage: 'transfer', bytesRead: 0 },
    });
    expect(fixture.objects.has('result.zip')).toBe(false);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(true);
    expect(fixture.progress.at(-1)?.status).toBe('completed');
  });

  it('reports a failed optional storage write on both initial commit and committed resume', async () => {
    const fixture: Fixture = await createFixture({ failPath: 'result.zip', wrapErrors: true });
    for (let i: number = 0; i < 2; i += 1) {
      const result: KnowledgeSyncParsedDocumentResponse = await synchronizePinned(fixture);
      expect(result).toMatchObject({
        completed: true,
        archiveRetention: { outcome: 'failed', stage: 'transfer' },
      });
      expect(JSON.stringify(result.archiveRetention)).not.toContain('result.zip');
    }
  });

  it('reports when the post-commit download cannot start', async () => {
    const fixture: Fixture = await createFixture();
    const original: typeof fetch = fetch;
    let downloads: number = 0;
    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!new Headers(init?.headers).has('range') && ++downloads === 2)
        return Promise.resolve(new Response(null, { status: 503 }));
      return original(url, init);
    });
    await expect(synchronizePinned(fixture)).resolves.toMatchObject({
      completed: true,
      archiveRetention: { outcome: 'failed', stage: 'download', bytesRead: 0, httpStatus: 503 },
    });
  });

  it('fails closed if the Range directory and the hashed response disagree even on metadata', async () => {
    const fixture: Fixture = await createFixture();
    const original: Uint8Array = fixture.archive.slice();
    const directory: number = Buffer.from(fixture.archive).indexOf(Buffer.from('504b0102', 'hex'));
    expect(directory).toBeGreaterThan(0);
    // Change the central directory external attributes, leaving payloads and CRCs intact.
    fixture.archive[directory + 38] ^= 1;
    const rangeFetch: typeof fetch = fetch;
    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Headers(init?.headers).has('range')
        ? rangeFetch(url, init)
        : Promise.resolve(
            new Response(original.slice(), {
              headers: { etag: '"archive"', 'content-length': String(original.length) },
            }),
          ),
    );
    await expect(synchronizePinned({ ...fixture, archive: original })).rejects.toMatchObject({
      code: 'ARCHIVE_VERIFICATION_FAILED',
      cause: { message: 'Parsed ZIP directory changed during checksum verification.' },
    });
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('rejects a forged checkpoint even if all ZIP bytes still match the published checksum', async () => {
    const fixture: Fixture = await createFixture();
    await synchronizePinned(fixture);
    const progress: ParsedDocumentSyncProgress = fixture.progress.at(-1)!;
    fixture.progress.push({
      ...progress,
      status: 'running',
      archiveEntryHashes: ['forged', ...(progress.archiveEntryHashes ?? []).slice(1)],
    });
    fixture.objects.delete('.knowhere-sdk/commit.json');
    await expect(synchronizePinned(fixture)).rejects.toMatchObject({
      code: 'ARCHIVE_VERIFICATION_FAILED',
    });
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('preserves cancellation during verification and never publishes the prefix', async () => {
    const fixture: Fixture = await createFixture();
    const controller = new AbortController();
    const cancellation = new Error('cancel verification');
    const original: typeof fetch = fetch;
    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!new Headers(init?.headers).has('range')) controller.abort(cancellation);
      return original(url, init);
    });
    await expect(synchronizePinned(fixture, controller.signal)).rejects.toBe(cancellation);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
    expect(fixture.progress.at(-1)?.status).toBe('running');
  });

  it('rejects a complete prefix followed by a truncated or extended response', async () => {
    for (const delta of [-1, 1]) {
      const fixture: Fixture = await createFixture();
      const original: typeof fetch = fetch;
      const bytes = new Uint8Array(fixture.archive.length + delta);
      bytes.set(fixture.archive.subarray(0, bytes.length));
      vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
        new Headers(init?.headers).has('range')
          ? original(url, init)
          : Promise.resolve(
              new Response(bytes, {
                headers: { etag: '"archive"', 'content-length': String(fixture.archive.length) },
              }),
            ),
      );
      await expect(synchronizePinned(fixture)).rejects.toMatchObject({
        code: 'ARCHIVE_VERIFICATION_FAILED',
      });
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
    }
  });

  it('does not retain a different ZIP served after verification under the same entity tag', async () => {
    const fixture: Fixture = await createFixture();
    const original: typeof fetch = fetch;
    let downloads: number = 0;
    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!new Headers(init?.headers).has('range') && ++downloads === 2)
        return Promise.resolve(
          new Response(new Uint8Array(fixture.archive.length), {
            headers: { etag: '"archive"', 'content-length': String(fixture.archive.length) },
          }),
        );
      return original(url, init);
    });
    await expect(synchronizePinned(fixture)).resolves.toMatchObject({
      completed: true,
      archiveRetention: { outcome: 'failed', stage: 'checksum' },
    });
    expect(downloads).toBe(2);
    expect(fixture.objects.has('result.zip')).toBe(false);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(true);
  });
});

describe('bounded parsed archive concurrency', () => {
  it.each([false, true])(
    'verifies an immutable snapshot containing byte-identical repeated resources with cache %s',
    async (cache: boolean) => {
      const fixture: Fixture = await createFixture({
        fileCount: 0,
        duplicateEntry: 'identical',
        cache,
      });
      const synchronize = (): Promise<KnowledgeSyncParsedDocumentResponse> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'snapshot',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          cacheResultArchive: cache,
          snapshot: {
            snapshotId: 'snapshot',
            stage: 'final',
            jobId: 'job',
            jobResultId: 'result',
            documentId: 'document',
            checksum: createHash('sha256').update(fixture.archive).digest('hex'),
            resultUrl: 'https://archive.example/result.zip',
            resultUrlExpiresAt: new Date('2030-01-01'),
          },
        });
      await expect(synchronize()).resolves.toMatchObject({ completed: true });
      await expect(synchronize()).resolves.toMatchObject({ completed: true });
    },
  );

  it.each([
    { sequential: false, hasPrefix: false },
    { sequential: true, hasPrefix: false },
    { sequential: true, hasPrefix: true },
  ])(
    'resumes and verifies ZIP64 descriptors with sequential=$sequential and prefix=$hasPrefix',
    async ({ sequential, hasPrefix }): Promise<void> => {
      const writer = new ZipWriter(new Uint8ArrayWriter(), {
        zip64: true,
        dataDescriptor: true,
        dataDescriptorSignature: true,
        useWebWorkers: false,
      });
      if (hasPrefix)
        await writer.add('prefix.txt', new TextReader('first'), {
          dataDescriptor: false,
          zip64: false,
        });
      await writer.add('source.pdf', new TextReader('x'.repeat(634)));
      await writer.add('manifest.json', new TextReader('{"job_id":"job"}'));
      await writer.add('chunks.json', new TextReader('[]'));
      const archive: Uint8Array = await writer.close();
      const fixture: Fixture = await createFixture({ archive, sequential });
      const checksum: string = createHash('sha256').update(archive).digest('hex');
      const synchronize = (): Promise<KnowledgeSyncParsedDocumentResponse> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'snapshot',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          retainResultArchive: true,
          limits: { maxEntriesPerSync: 2 },
          snapshot: {
            snapshotId: 'snapshot',
            stage: 'final',
            jobId: 'job',
            jobResultId: 'result',
            documentId: 'document',
            checksum,
            resultUrl: 'https://archive.example/result.zip',
            resultUrlExpiresAt: new Date('2030-01-01'),
          },
        });
      await expect(synchronize()).resolves.toMatchObject({ completed: false });
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
      await expect(synchronize()).resolves.toMatchObject({ completed: true });
      if (hasPrefix)
        expect(fixture.finished.filter((path) => path === 'prefix.txt')).toHaveLength(1);
      expect(fixture.progress.at(-1)?.status).toBe('completed');
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(true);
      expect(fixture.objects.get('source.pdf')?.length).toBe(634);
      expect(fixture.objects.get('result.zip')).toEqual(Buffer.from(archive));
    },
  );

  it('rejects corrupt ZIP64 entries when the origin ignores Range', async (): Promise<void> => {
    const writer = new ZipWriter(new Uint8ArrayWriter(), {
      zip64: true,
      dataDescriptor: true,
      dataDescriptorSignature: true,
      useWebWorkers: false,
    });
    await writer.add('manifest.json', new TextReader('{"job_id":"job"}'));
    await writer.add('chunks.json', new TextReader('[]'));
    const archive: Buffer = Buffer.from(await writer.close());
    const directory: number = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(directory).toBeGreaterThan(0);
    // Change only the first central directory CRC, preserving the compressed payload.
    archive.writeUInt32LE(0, directory + 16);
    const fixture: Fixture = await createFixture({ archive, sequential: true });
    await expect(fixture.sync()).rejects.toThrow();
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('continues across byte-identical duplicate archive resources', async () => {
    const fixture: Fixture = await createFixture({ fileCount: 0, duplicateEntry: 'identical' });
    for (let segment: number = 0; segment < 4; segment += 1) {
      const result: KnowledgeSyncParsedDocumentResponse = await fixture.sync({
        maxEntriesPerSync: 1,
      });
      if (result.completed) break;
    }
    expect(fixture.progress.at(-1)).toMatchObject({ status: 'completed', nextArchiveEntry: 3 });
    expect(
      fixture.started.filter((path: string): boolean => path === 'images/first.png'),
    ).toHaveLength(1);
    expect(Buffer.from(fixture.objects.get('images/first.png') ?? []).toString()).toBe(
      'original-image',
    );
  });

  it('rejects conflicting duplicate paths before starting uploads', async () => {
    const fixture: Fixture = await createFixture({ fileCount: 0, duplicateEntry: 'conflicting' });
    await expect(fixture.sync()).rejects.toThrow('Duplicate parsed result path');
    expect(fixture.started).toHaveLength(0);
    expect(fixture.progress).toHaveLength(0);
  });

  it('pins the archive before a first-entry timeout and resumes in a new invocation', async () => {
    const fixture: Fixture = await createFixture();
    const deadline: AbortController = createSegmentDeadline();
    let hasHeldEntry: boolean = false;
    const write = fixture.storage.writeObjectStream?.bind(fixture.storage);
    if (!write) throw new Error('Fixture requires streaming storage.');
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      if (params.path === 'manifest.json') {
        hasHeldEntry = true;
        await new Promise<void>((_resolve, reject) => {
          params.signal?.addEventListener(
            'abort',
            () => reject(readCancellationReason(params.signal)),
            {
              once: true,
            },
          );
        });
      }
      return write(params);
    };
    const pending: Promise<KnowledgeSyncParsedDocumentResponse> = fixture.sync(
      { archiveSyncDeadlineMs: 60_000, maxConcurrentFiles: 1 },
      AbortSignal.timeout(2_000),
    );
    await vi.waitFor(() => expect(hasHeldEntry).toBe(true));
    const pin: ParsedDocumentSyncProgress | undefined = fixture.progress.at(-1);
    deadline.abort(new DOMException('Segment budget expired', 'TimeoutError'));
    await expect(pending).resolves.toMatchObject({ completed: false, revisionKey: 'revision' });
    expect(pin).toMatchObject({
      pinnedRevisionKey: 'revision',
      nextArchiveEntry: 0,
      archiveEntryHashes: [],
      status: 'running',
    });
    expect(pin?.archiveIdentity).toEqual(expect.any(String));
    fixture.storage.writeObjectStream = write;
    await expect(fixture.sync()).resolves.toMatchObject({ completed: true });
    expect(fixture.progress.at(-1)).toMatchObject({ nextArchiveEntry: 10, status: 'completed' });
  });

  it('reports checkpoint failure instead of acknowledging a deadline handoff', async () => {
    const fixture: Fixture = await createFixture();
    const deadline: AbortController = createSegmentDeadline();
    let hasHeldEntry: boolean = false;
    const checkpointFailure: Error = new Error('Checkpoint persistence unavailable');
    const write = fixture.storage.writeObjectStream?.bind(fixture.storage);
    if (!write) throw new Error('Fixture requires streaming storage.');
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      if (params.path === 'file-1.txt') {
        hasHeldEntry = true;
        await new Promise<void>((_resolve, reject) => {
          params.signal?.addEventListener(
            'abort',
            () => reject(readCancellationReason(params.signal)),
            {
              once: true,
            },
          );
        });
      }
      return write(params);
    };
    const writeProgress = fixture.storage.writeSyncProgress.bind(fixture.storage);
    fixture.storage.writeSyncProgress = (progress): Promise<void> =>
      progress.nextArchiveEntry === 0 ? writeProgress(progress) : Promise.reject(checkpointFailure);
    const pending: Promise<KnowledgeSyncParsedDocumentResponse> = fixture.sync(
      {
        archiveSyncDeadlineMs: 60_000,
        maxConcurrentFiles: 3,
        checkpointFileInterval: 100,
        checkpointIntervalMs: 60_000,
      },
      AbortSignal.timeout(2_000),
    );
    await vi.waitFor(() => {
      expect(hasHeldEntry).toBe(true);
      expect(fixture.finished).toContain('file-0.txt');
    });
    deadline.abort(new DOMException('Segment budget expired', 'TimeoutError'));
    await expect(pending).rejects.toBe(checkpointFailure);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('checkpoints the contiguous prefix when an active entry reaches the segment deadline and resumes', async () => {
    const fixture: Fixture = await createFixture();
    const deadline: AbortController = createSegmentDeadline();
    let hasHeldEntry: boolean = false;
    const write = fixture.storage.writeObjectStream?.bind(fixture.storage);
    if (!write) throw new Error('Fixture requires streaming storage.');
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      if (params.path === 'file-1.txt') {
        hasHeldEntry = true;
        await new Promise<void>((_resolve, reject) => {
          if (params.signal?.aborted) reject(readCancellationReason(params.signal));
          else
            params.signal?.addEventListener(
              'abort',
              () => reject(readCancellationReason(params.signal)),
              {
                once: true,
              },
            );
        });
      }
      return write(params);
    };
    const pending: Promise<KnowledgeSyncParsedDocumentResponse> = fixture.sync(
      {
        archiveSyncDeadlineMs: 60_000,
        maxConcurrentFiles: 3,
        checkpointFileInterval: 10,
        checkpointIntervalMs: 60_000,
      },
      AbortSignal.timeout(2_000),
    );
    await vi.waitFor(() => {
      expect(hasHeldEntry).toBe(true);
      expect(fixture.finished).toContain('file-0.txt');
    });
    deadline.abort(new DOMException('Segment budget expired', 'TimeoutError'));
    await expect(pending).resolves.toMatchObject({ completed: false, revisionKey: 'revision' });
    expect(fixture.progress.at(-1)).toMatchObject({ status: 'running', nextArchiveEntry: 3 });
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
    const alreadyCopied: string[] = fixture.finished.slice(0, 3);
    fixture.storage.writeObjectStream = write;
    await expect(fixture.sync()).resolves.toMatchObject({ completed: true });
    expect(fixture.progress.at(-1)).toMatchObject({ status: 'completed', nextArchiveEntry: 10 });
    for (const path of alreadyCopied)
      expect(
        fixture.finished.filter((finished: string): boolean => finished === path),
      ).toHaveLength(1);
  });

  it('copies Range entries concurrently and provides the expected uncompressed length', async () => {
    const fixture: Fixture = await createFixture({ delays: { 'manifest.json': 20 } });
    await fixture.sync({ maxConcurrentFiles: 3, checkpointFileInterval: 4 });
    expect(fixture.getPeak()).toBe(3);
    expect(fixture.lengths.get('manifest.json')).toBe(Buffer.byteLength('{"job_id":"job"}'));
    expect(fixture.progress.at(-1)).toMatchObject({ status: 'completed', nextArchiveEntry: 10 });
  });

  it('batches checkpoints and stops scheduling while the checkpoint is blocked', async () => {
    const fixture: Fixture = await createFixture();
    let releaseCheckpoint: (() => void) | undefined;
    const checkpointGate: Promise<void> = new Promise((resolve) => {
      releaseCheckpoint = resolve;
    });
    let markCheckpoint: (() => void) | undefined;
    const checkpointStarted: Promise<void> = new Promise((resolve) => {
      markCheckpoint = resolve;
    });
    fixture.storage.writeSyncProgress = async (value): Promise<void> => {
      fixture.progress.push(value);
      if ((value.nextArchiveEntry ?? 0) > 0 && fixture.progress.length === 2) {
        markCheckpoint?.();
        await checkpointGate;
      }
    };
    const sync: Promise<unknown> = fixture.sync({
      maxConcurrentFiles: 3,
      checkpointFileInterval: 4,
    });
    await checkpointStarted;
    const startedAtCheckpoint: number = fixture.started.length;
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    expect(fixture.started.length).toBe(startedAtCheckpoint);
    releaseCheckpoint?.();
    await sync;
    const running: ParsedDocumentSyncProgress[] = fixture.progress.filter(
      (value) => value.status === 'running' && (value.nextArchiveEntry ?? 0) > 0,
    );
    expect(running.length).toBeLessThan(10);
    expect(running[0].nextArchiveEntry).toBeGreaterThanOrEqual(4);
    expect(running[0].nextArchiveEntry).toBeLessThanOrEqual(6);
  });

  it('flushes only the contiguous successful prefix and settles all writes after a failure', async () => {
    const fixture: Fixture = await createFixture({ failPath: 'file-0.txt' });
    const writeStream: ParsedDocumentStorage['writeObjectStream'] =
      fixture.storage.writeObjectStream?.bind(fixture.storage);
    if (!writeStream) throw new Error('Failure fixture requires stream storage.');
    let confirmPrefix: (() => void) | undefined;
    const prefixCompleted: Promise<void> = new Promise((resolve) => {
      confirmPrefix = resolve;
    });
    const successfulPaths: Set<string> = new Set();
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      if (params.path === 'file-0.txt') await prefixCompleted;
      const result: ParsedDocumentWriteObjectResult = await writeStream(params);
      successfulPaths.add(params.path);
      if (successfulPaths.has('manifest.json') && successfulPaths.has('chunks.json'))
        confirmPrefix?.();
      return result;
    };
    await expect(
      fixture.sync({ maxConcurrentFiles: 3, checkpointFileInterval: 20 }),
    ).rejects.toThrow(/write failed/);
    expect(fixture.progress.at(-1)?.nextArchiveEntry).toBe(2);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
    const writesAtReturn: number = fixture.finished.length;
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(fixture.finished.length).toBe(writesAtReturn);
  });

  it('flushes a successful prefix on caller cancellation and settles active writes', async () => {
    const controller: AbortController = new AbortController();
    const fixture: Fixture = await createFixture({ delays: { 'chunks.json': 30 } });
    const writeStream: ParsedDocumentStorage['writeObjectStream'] =
      fixture.storage.writeObjectStream?.bind(fixture.storage);
    if (!writeStream) throw new Error('Cancellation fixture requires stream storage.');
    const successfulPaths: Set<string> = new Set();
    let confirmPrefix: (() => void) | undefined;
    const prefixCompleted: Promise<void> = new Promise((resolve) => {
      confirmPrefix = resolve;
    });
    let confirmPendingWrite: (() => void) | undefined;
    const pendingWriteStarted: Promise<void> = new Promise((resolve) => {
      confirmPendingWrite = resolve;
    });
    const cancelled: Promise<void> = new Promise((resolve) => {
      controller.signal.addEventListener('abort', (): void => resolve(), { once: true });
    });
    let pendingWrites: number = 0;
    let settledWrites: number = 0;
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      if (params.path === 'manifest.json' || params.path === 'chunks.json') {
        const result: ParsedDocumentWriteObjectResult = await writeStream(params);
        successfulPaths.add(params.path);
        if (successfulPaths.size === 2) confirmPrefix?.();
        return result;
      }
      pendingWrites += 1;
      confirmPendingWrite?.();
      try {
        await cancelled;
        params.signal?.throwIfAborted();
        throw new Error('Cancellation signal was not propagated to the active write.');
      } finally {
        pendingWrites -= 1;
        settledWrites += 1;
      }
    };
    const sync: Promise<unknown> = fixture.sync(
      { maxConcurrentFiles: 3, checkpointFileInterval: 20 },
      controller.signal,
    );
    const rejectedSync: Promise<void> = expect(sync).rejects.toThrow(/Caller stopped/);
    await Promise.all([prefixCompleted, pendingWriteStarted]);
    expect(successfulPaths).toEqual(new Set(['manifest.json', 'chunks.json']));
    expect(fixture.finished).toHaveLength(2);
    expect(pendingWrites).toBeGreaterThan(0);
    controller.abort(new Error('Caller stopped'));
    await rejectedSync;
    expect(fixture.progress.at(-1)?.nextArchiveEntry).toBe(2);
    expect(fixture.finished).toHaveLength(2);
    expect(pendingWrites).toBe(0);
    expect(settledWrites).toBeGreaterThan(0);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it.each([
    { failure: 'etag', concurrency: 1 },
    { failure: 'etag', concurrency: 2 },
    { failure: 'etag', concurrency: 4 },
    { failure: 'http', concurrency: 4 },
    { failure: 'truncated', concurrency: 4 },
  ] as const)(
    'cancels cached Range reads before decoder cleanup after $failure failure at concurrency $concurrency',
    async ({ failure, concurrency }) => {
      const fixture: Fixture = await createFixture({
        cache: true,
        largeEntries: true,
        fileCount: 4,
        wrapErrors: true,
      });
      const archive: Buffer = Buffer.from(fixture.archive);
      const headerOffset: number = archive.indexOf(Buffer.from('file-0.txt')) - 30;
      expect(archive.readUInt32LE(headerOffset)).toBe(0x04034b50);
      const dataOffset: number = headerOffset + 30 + Buffer.byteLength('file-0.txt');
      const dataEnd: number = dataOffset + archive.readUInt32LE(headerOffset + 18);
      let isInvalid: boolean = false;
      let markFailure: (() => void) | undefined;
      const failedResponse: Promise<void> = new Promise((resolve) => {
        markFailure = resolve;
      });
      const originalFetch: typeof fetch = fetch;
      vi.stubGlobal(
        'fetch',
        async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
          const response: Response = await originalFetch(input, init);
          const url: string =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const range: string | null = new Headers(init?.headers).get('range');
          const offset: number = Number(/^bytes=(\d+)-/.exec(range ?? '')?.[1] ?? -1);
          if (
            !isInvalid ||
            !url.startsWith('https://cache.example/') ||
            offset < dataOffset ||
            offset >= dataEnd
          )
            return response;
          markFailure?.();
          const headers: Headers = new Headers(response.headers);
          if (failure === 'http') {
            await response.body?.cancel();
            return new Response('Service unavailable', { status: 503 });
          }
          if (failure === 'truncated') {
            const bytes: Uint8Array = new Uint8Array(await response.arrayBuffer());
            return new Response(bytes.subarray(0, bytes.length - 1), {
              status: response.status,
              headers,
            });
          }
          headers.set('etag', '"changed-cache"');
          return new Response(response.body, { status: response.status, headers });
        },
      );
      const sync = (signal?: AbortSignal, maxEntriesPerSync?: number): Promise<unknown> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'revision',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          cacheResultArchive: true,
          signal,
          limits: {
            maxConcurrentFiles: concurrency,
            checkpointFileInterval: 10,
            maxEntriesPerSync,
          },
        });
      expect(await sync(undefined, 2)).toMatchObject({ completed: false });
      isInvalid = true;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the current reader below.
      const getEntries = ZipReader.prototype.getEntries;
      vi.spyOn(ZipReader.prototype, 'getEntries').mockImplementation(async function (
        this: ZipReader<unknown>,
        options,
      ) {
        const entries = await getEntries.call(this, options);
        for (const entry of entries) {
          if (entry.directory || entry.filename !== 'file-0.txt') continue;
          const getData = entry.getData.bind(entry);
          vi.spyOn(entry, 'getData').mockImplementation(async (writable, entryOptions) => {
            if (!isInvalid) return getData(writable, entryOptions);
            if (!(writable instanceof WritableStream))
              throw new Error('Expected a stream decoder sink.');
            const writer: WritableStreamDefaultWriter<unknown> = writable.getWriter();
            const destination: WritableStream<Uint8Array> = new WritableStream<Uint8Array>({
              write: (chunk): Promise<void> => writer.write(chunk),
              close: (): Promise<void> => writer.close(),
              async abort(error: unknown): Promise<void> {
                // Decoder cleanup needs its input cancelled before releasing the output lock.
                await new Promise<void>((resolve) => {
                  if (entryOptions?.signal?.aborted) resolve();
                  else
                    entryOptions?.signal?.addEventListener('abort', (): void => resolve(), {
                      once: true,
                    });
                });
                await writer.abort(error);
              },
            });
            try {
              return await getData(destination, entryOptions);
            } finally {
              writer.releaseLock();
            }
          });
        }
        return entries;
      });
      const controller: AbortController = new AbortController();
      const outcome: Promise<string> = sync(controller.signal).then(
        (): string => 'completed',
        (): string => 'rejected',
      );
      try {
        await failedResponse;
        expect(
          await Promise.race([
            outcome,
            new Promise<string>((resolve) => setTimeout((): void => resolve('pending'), 250)),
          ]),
        ).toBe('rejected');
      } finally {
        controller.abort(new Error('Release the regression fixture after assertion.'));
        await outcome;
      }
      expect(fixture.progress.at(-1)).toMatchObject({
        nextArchiveEntry: 2,
        archiveCacheBypassed: true,
      });
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
      const writesAtReturn: number = fixture.finished.length;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(fixture.finished).toHaveLength(writesAtReturn);
      isInvalid = false;
      expect(await sync()).toMatchObject({ completed: true });
    },
  );

  it.each(['http', 'etag', 'network', 'origin-http'] as const)(
    'cancels queued upload consumers after unread cached %s failure',
    async (failure): Promise<void> => {
      const originalWorkerCount: number =
        typeof navigator === 'undefined' ? 2 : navigator.hardwareConcurrency;
      configure({ maxWorkers: 1 });
      const fixture: Fixture = await createFixture({
        cache: true,
        entropyBytes: 1_200_000,
        fileCount: 2,
      });
      const synchronize = (signal?: AbortSignal, maxEntriesPerSync?: number): Promise<unknown> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'revision',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          cacheResultArchive: failure !== 'origin-http',
          limits: { maxConcurrentFiles: 2, maxEntriesPerSync },
          signal,
        });
      await synchronize(undefined, 2);
      const archive: Buffer = Buffer.from(fixture.archive);
      const badOffset: number =
        archive.indexOf(Buffer.from('file-1.txt')) + Buffer.byteLength('file-1.txt');
      let markFailure: (() => void) | undefined;
      const failedResponse: Promise<void> = new Promise((resolve) => {
        markFailure = resolve;
      });
      const originalFetch: typeof fetch = fetch;
      let isInvalid: boolean = true;
      vi.stubGlobal(
        'fetch',
        async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
          const url: string =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const offset: number = Number(
            /^bytes=(\d+)-/.exec(new Headers(init?.headers).get('range') ?? '')?.[1] ?? -1,
          );
          const response: Response = await originalFetch(input, init);
          if (
            isInvalid &&
            url.startsWith(
              failure === 'origin-http' ? 'https://archive.example/' : 'https://cache.example/',
            ) &&
            offset === badOffset
          ) {
            markFailure?.();
            if (failure === 'etag') {
              const headers: Headers = new Headers(response.headers);
              headers.set('etag', '"invalid-cache"');
              return new Response(response.body, { status: response.status, headers });
            }
            await response.body?.cancel();
            if (failure === 'network') throw new TypeError('Cached transport unavailable');
            const body: ReadableStream<Uint8Array> | string =
              failure === 'origin-http'
                ? new ReadableStream<Uint8Array>({
                    cancel: () =>
                      new Promise<void>((resolve) => {
                        if (init?.signal?.aborted) resolve();
                        else
                          init?.signal?.addEventListener('abort', () => resolve(), { once: true });
                      }),
                  })
                : 'Cached response unavailable';
            return new Response(body, { status: 500 });
          }
          return response;
        },
      );
      let release: (() => void) | undefined;
      const permit: Promise<void> = new Promise((resolve) => {
        release = resolve;
      });
      const write = fixture.storage.writeObjectStream!.bind(fixture.storage);
      fixture.storage.writeObjectStream = async (
        params: ParsedDocumentWriteObjectStreamParams,
      ): Promise<ParsedDocumentWriteObjectResult> => {
        // Models a backpressured adapter waiting for another document's capacity.
        if (params.path.startsWith('file-')) {
          await Promise.race([
            permit,
            new Promise<never>((_resolve, reject) => {
              if (params.signal?.aborted)
                reject(
                  new Error('Storage capacity wait cancelled', { cause: params.signal.reason }),
                );
              else
                params.signal?.addEventListener(
                  'abort',
                  () =>
                    reject(
                      new Error('Storage capacity wait cancelled', {
                        cause: params.signal?.reason,
                      }),
                    ),
                  { once: true },
                );
            }),
          ]);
        }
        return write(params);
      };
      const controller: AbortController = new AbortController();
      const outcome: Promise<string> = synchronize(controller.signal).then(
        (): string => 'completed',
        (): string => 'rejected',
      );
      try {
        await failedResponse;
        expect(
          await Promise.race([
            outcome,
            new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 250)),
          ]),
        ).toBe('rejected');
        expect(fixture.progress.at(-1)?.archiveCacheBypassed === true).toBe(
          failure !== 'origin-http',
        );
        expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
      } finally {
        release?.();
        controller.abort(new Error('Release the backpressured fixture'));
        await outcome;
        configure({ maxWorkers: originalWorkerCount });
      }
      const writesAtReturn: number = fixture.finished.length;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(fixture.finished).toHaveLength(writesAtReturn);
      isInvalid = false;
      expect(await synchronize()).toMatchObject({ completed: true });
    },
  );

  it('interrupts a decoder awaiting output cleanup when the caller cancels', async () => {
    const fixture: Fixture = await createFixture();
    const controller: AbortController = new AbortController();
    const reason: Error = new Error('Caller cancelled the archive.');
    let heldWriter: WritableStreamDefaultWriter<Uint8Array> | undefined;
    let markWaiting: (() => void) | undefined;
    const waiting: Promise<void> = new Promise((resolve) => {
      markWaiting = resolve;
    });
    let hasSettledProducer: boolean = false;
    let markConsumed: (() => void) | undefined;
    const consumed: Promise<void> = new Promise((resolve) => {
      markConsumed = resolve;
    });
    fixture.storage.writeObjectStream = async (
      params,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      const reader: ReadableStreamDefaultReader<Uint8Array> = params.body.getReader();
      try {
        while (true) {
          const part: ReadableStreamReadResult<Uint8Array> = await reader.read();
          if (part.done) break;
          params.signal?.throwIfAborted();
          markConsumed?.();
        }
        return params;
      } finally {
        reader.releaseLock();
      }
    };
    const entry: FileEntry = {
      filename: 'manifest.json',
      directory: false,
      uncompressedSize: 16,
      signature: 0,
      async getData(writable: WritableStream<Uint8Array>): Promise<void> {
        const writer: WritableStreamDefaultWriter<Uint8Array> = writable.getWriter();
        heldWriter = writer;
        try {
          await writer.write(Buffer.from('{"job_id":"job"}'));
          markWaiting?.();
          await writer.closed;
        } finally {
          writer.releaseLock();
          hasSettledProducer = true;
        }
      },
    } as FileEntry;
    vi.spyOn(ZipReader.prototype, 'getEntries').mockResolvedValue([entry]);
    const outcome: Promise<string> = fixture.sync(undefined, controller.signal).then(
      (): string => 'completed',
      (): string => 'rejected',
    );
    try {
      await waiting;
      await consumed;
      controller.abort(reason);
      expect(
        await Promise.race([
          outcome,
          new Promise<string>((resolve) => setTimeout((): void => resolve('pending'), 100)),
        ]),
      ).toBe('rejected');
      expect(hasSettledProducer).toBe(true);
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
    } finally {
      await heldWriter?.abort(reason).catch((): void => undefined);
      await outcome;
    }
  });

  it('rejects a producer failure while its writable is locked without hanging the sink', async () => {
    const fixture: Fixture = await createFixture();
    let rejectProducer: (() => void) | undefined;
    const producerRejected: Promise<void> = new Promise((resolve) => {
      rejectProducer = resolve;
    });
    let heldWriter: WritableStreamDefaultWriter<Uint8Array> | undefined;
    const entry: FileEntry = {
      filename: 'manifest.json',
      directory: false,
      uncompressedSize: 16,
      signature: 0,
      getData(writable: WritableStream<Uint8Array>): Promise<void> {
        heldWriter = writable.getWriter();
        void heldWriter.closed.catch((): void => undefined);
        rejectProducer?.();
        return Promise.reject(new Error('Locked producer failed'));
      },
    } as FileEntry;
    vi.spyOn(ZipReader.prototype, 'getEntries').mockResolvedValue([entry]);
    fixture.storage.writeObjectStream = async (
      params: ParsedDocumentWriteObjectStreamParams,
    ): Promise<ParsedDocumentWriteObjectResult> => {
      await params.body.pipeTo(new WritableStream<Uint8Array>());
      return params;
    };
    const result: Promise<string> = fixture.sync().then(
      (): string => 'completed',
      (error: unknown): string => (error instanceof Error ? error.message : 'unknown failure'),
    );
    try {
      await producerRejected;
      const state: string = await Promise.race([
        result,
        new Promise<string>((resolve) => setImmediate((): void => resolve('pending'))),
      ]);
      expect(state).toBe('Locked producer failed');
    } finally {
      await heldWriter?.abort(new Error('Release held producer fixture'));
      heldWriter?.releaseLock();
      await result;
    }
  });

  it('rejects a late producer error after body EOF before checkpointing successful bytes', async () => {
    const fixture: Fixture = await createFixture();
    const entry: FileEntry = {
      filename: 'manifest.json',
      directory: false,
      uncompressedSize: 16,
      signature: 0,
      async getData(writable: WritableStream<Uint8Array>): Promise<void> {
        const writer: WritableStreamDefaultWriter<Uint8Array> = writable.getWriter();
        try {
          await writer.write(Buffer.from('{"job_id":"job"}'));
          await writer.close();
        } finally {
          writer.releaseLock();
        }
        throw new Error('Late producer failed');
      },
    } as FileEntry;
    vi.spyOn(ZipReader.prototype, 'getEntries').mockResolvedValue([
      entry,
      { ...entry, filename: 'chunks.json' },
    ]);
    await expect(fixture.sync({ maxEntriesPerSync: 1 })).rejects.toThrow('Late producer failed');
    expect(fixture.progress).toHaveLength(1);
    expect(fixture.progress[0].nextArchiveEntry).toBe(0);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('waits for Range producer cleanup before returning an incomplete segment', async () => {
    const fixture: Fixture = await createFixture();
    let startCleanup: (() => void) | undefined;
    const cleanupStarted: Promise<void> = new Promise((resolve) => {
      startCleanup = resolve;
    });
    let releaseCleanup: (() => void) | undefined;
    const cleanupGate: Promise<void> = new Promise((resolve) => {
      releaseCleanup = resolve;
    });
    let hasCleanedProducer: boolean = false;
    const entry: FileEntry = {
      filename: 'manifest.json',
      directory: false,
      uncompressedSize: 16,
      signature: 0,
      async getData(writable: WritableStream<Uint8Array>): Promise<void> {
        const writer: WritableStreamDefaultWriter<Uint8Array> = writable.getWriter();
        try {
          await writer.write(Buffer.from('{"job_id":"job"}'));
          await writer.close();
        } finally {
          writer.releaseLock();
          startCleanup?.();
          await cleanupGate;
          hasCleanedProducer = true;
        }
      },
    } as FileEntry;
    vi.spyOn(ZipReader.prototype, 'getEntries').mockResolvedValue([
      entry,
      { ...entry, filename: 'chunks.json' },
    ]);
    const sync: Promise<unknown> = fixture.sync({ maxEntriesPerSync: 1 });
    try {
      await cleanupStarted;
      const state: string = await Promise.race([
        sync.then((): string => 'returned'),
        new Promise<string>((resolve) => setImmediate((): void => resolve('waiting'))),
      ]);
      expect(state).toBe('waiting');
      expect(hasCleanedProducer).toBe(false);
      expect(fixture.progress).toHaveLength(1);
      expect(fixture.progress[0].nextArchiveEntry).toBe(0);
    } finally {
      releaseCleanup?.();
      await sync;
    }
    expect(hasCleanedProducer).toBe(true);
    expect(fixture.progress.at(-1)?.nextArchiveEntry).toBe(1);
    expect(await sync).toMatchObject({ completed: false });
  });

  it('counts started entries against the segment limit and marks its checkpoint boundary', async () => {
    const fixture: Fixture = await createFixture();
    const options: Array<{ readonly isSegmentBoundary?: boolean } | undefined> = [];
    fixture.storage.writeSyncProgress = (value, checkpointOptions): Promise<void> => {
      fixture.progress.push(value);
      options.push(checkpointOptions);
      return Promise.resolve();
    };
    expect(
      await fixture.sync({
        maxConcurrentFiles: 3,
        checkpointFileInterval: 20,
        maxEntriesPerSync: 4,
      }),
    ).toMatchObject({ completed: false });
    expect(fixture.started).toHaveLength(4);
    expect(fixture.progress.at(-1)?.nextArchiveEntry).toBe(4);
    expect(options.at(-1)?.isSegmentBoundary).toBe(true);
  });

  it('forces sequential archive sources to use one active entry', async () => {
    const fixture: Fixture = await createFixture({ sequential: true });
    await fixture.sync({ maxConcurrentFiles: 4, checkpointFileInterval: 4 });
    expect(fixture.getPeak()).toBe(1);
    expect(fixture.lengths.get('manifest.json')).toBe(Buffer.byteLength('{"job_id":"job"}'));
  });

  it('flushes on the elapsed checkpoint interval before starting more entries', async () => {
    const fixture: Fixture = await createFixture({
      delays: { 'manifest.json': 10, 'chunks.json': 10 },
    });
    await fixture.sync({
      maxConcurrentFiles: 2,
      checkpointFileInterval: 50,
      checkpointIntervalMs: 3,
    });
    expect(
      fixture.progress.find((value) => (value.nextArchiveEntry ?? 0) > 0)?.nextArchiveEntry,
    ).toBe(2);
    expect(fixture.progress.filter((value) => value.status === 'running').length).toBeGreaterThan(
      1,
    );
  });

  it.each([
    'maxConcurrentFiles',
    'checkpointFileInterval',
    'checkpointIntervalMs',
    'maxEntriesPerSync',
    'archiveSyncDeadlineMs',
  ] as const)('rejects invalid %s before any network access', async (name) => {
    const fixture: Fixture = await createFixture();
    await expect(fixture.sync({ [name]: 0 })).rejects.toThrow(new RegExp(name));
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it('uses one full origin fetch when caching and retaining the archive together', async () => {
    const fixture: Fixture = await createFixture({ cache: true });
    await syncRemoteResultArchive({
      documentId: 'document',
      revisionKey: 'revision',
      jobId: 'job',
      resultUrl: 'https://archive.example/result.zip',
      storage: fixture.storage,
      cacheResultArchive: true,
      retainResultArchive: true,
    });
    expect(fixture.started.filter((path) => path === 'result.zip')).toHaveLength(1);
    const fullFetches: number = fixture.fetch.mock.calls.filter((call: readonly unknown[]) => {
      const init: RequestInit | undefined = call[1] as RequestInit | undefined;
      return !new Headers(init?.headers).has('range');
    }).length;
    expect(fullFetches).toBe(1);
  });

  it('verifies progressive cached bytes without downloading the full origin twice', async () => {
    const fixture: Fixture = await createFixture({ cache: true });
    const response: Response = await fetch('https://archive.example/result.zip');
    const archive: Uint8Array = new Uint8Array(await response.arrayBuffer());
    fixture.fetch.mockClear();
    await syncRemoteResultArchive({
      documentId: 'document',
      revisionKey: 'snapshot',
      jobId: 'job',
      resultUrl: 'https://archive.example/result.zip',
      storage: fixture.storage,
      cacheResultArchive: true,
      retainResultArchive: true,
      snapshot: {
        snapshotId: 'snapshot',
        stage: 'baseline',
        documentId: 'document',
        jobId: 'job',
        jobResultId: 'result',
        checksum: createHash('sha256').update(archive).digest('hex'),
        resultUrl: 'https://archive.example/result.zip',
        resultUrlExpiresAt: new Date('2030-01-01'),
      },
    });
    const originDownloads: number = fixture.fetch.mock.calls.filter(
      (call: readonly unknown[]) =>
        String(call[0]).includes('archive.example') &&
        !new Headers((call[1] as RequestInit | undefined)?.headers).has('range'),
    ).length;
    expect(originDownloads).toBe(1);
    expect(Array.from(fixture.objects.get('result.zip') ?? [])).toEqual(Array.from(archive));
  });

  it('verifies a legacy sequential checkpoint when resuming through cached Range transport', async () => {
    const options = { sequential: true, cache: true };
    const fixture: Fixture = await createFixture(options);
    await fixture.sync({ maxEntriesPerSync: 2 });
    const checkpoint: string | undefined = fixture.progress.at(-1)?.archiveIdentity;
    options.sequential = false;
    await syncRemoteResultArchive({
      documentId: 'document',
      revisionKey: 'revision',
      jobId: 'job',
      resultUrl: 'https://archive.example/result.zip',
      storage: fixture.storage,
      cacheResultArchive: true,
    });
    expect(fixture.progress.at(-1)).toMatchObject({
      status: 'completed',
      archiveIdentity: checkpoint,
    });
    expect(fixture.started.filter((path) => path === 'manifest.json')).toHaveLength(1);
    expect(fixture.started.filter((path) => path === 'chunks.json')).toHaveLength(1);
  });

  it('resumes cached Range checkpoints through sequential origin after persistent cache bypass', async () => {
    const fixture: Fixture = await createFixture({ cache: true, originSequential: true });
    const sync = (maxEntriesPerSync: number): Promise<unknown> =>
      syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage: fixture.storage,
        cacheResultArchive: true,
        limits: { maxEntriesPerSync },
      });
    expect(await sync(1)).toMatchObject({ completed: false });
    const checkpoint: ParsedDocumentSyncProgress | undefined = fixture.progress.at(-1);
    fixture.storage.getObjectUrl = (): Promise<null> => Promise.resolve(null);
    expect(await sync(1)).toMatchObject({ completed: false });
    expect(await sync(100)).toMatchObject({ completed: true });
    expect(typeof checkpoint?.archiveDownloadIdentity).toBe('string');
    for (const progress of fixture.progress) {
      expect(progress.archiveIdentity).toBe(checkpoint?.archiveIdentity);
      expect(progress.archiveDownloadIdentity).toBe(checkpoint?.archiveDownloadIdentity);
    }
    expect(fixture.progress.at(-1)?.archiveCacheBypassed).toBe(true);
    expect(fixture.started.filter((path) => path === 'manifest.json')).toHaveLength(1);
    expect(fixture.started.filter((path) => path === 'chunks.json')).toHaveLength(1);
    expect(await sync(1)).toMatchObject({ completed: false });
    expect(fixture.progress.at(-1)).toMatchObject({
      archiveIdentity: checkpoint?.archiveIdentity,
      archiveDownloadIdentity: checkpoint?.archiveDownloadIdentity,
      nextArchiveEntry: 1,
    });
  });

  it.each(['changed origin', 'missing origin proof', 'changed saved prefix'] as const)(
    'rejects sequential fallback from cached Range with %s',
    async (mode) => {
      const fixture: Fixture = await createFixture({ cache: true, originSequential: true });
      const sync = (): Promise<unknown> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'revision',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          cacheResultArchive: true,
          limits: { maxEntriesPerSync: 1 },
        });
      await sync();
      fixture.storage.getObjectUrl = (): Promise<null> => Promise.resolve(null);
      const checkpoint: ParsedDocumentSyncProgress = fixture.progress.at(-1)!;
      if (mode === 'changed origin') {
        const originalFetch: typeof fetch = fetch;
        vi.stubGlobal(
          'fetch',
          async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            const response: Response = await originalFetch(input, init);
            const headers: Headers = new Headers(response.headers);
            headers.set('etag', '"changed-origin"');
            return new Response(response.body, { status: response.status, headers });
          },
        );
      } else {
        fixture.progress.push({
          ...checkpoint,
          ...(mode === 'missing origin proof'
            ? { archiveDownloadIdentity: undefined }
            : { archiveEntryHashes: ['different saved entry hash'] }),
        });
      }
      await expect(sync()).rejects.toThrow(
        mode === 'changed saved prefix' ? /entry changed while resuming/ : /identity changed/,
      );
      expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
      expect(fixture.started.filter((path) => path !== 'result.zip')).toHaveLength(1);
    },
  );

  it('retains cached origin proof when extraction failure persists bypass before sequential resume', async () => {
    let isInvalid: boolean = false;
    const fixture: Fixture = await createFixture({
      cache: true,
      originSequential: true,
      wrapErrors: true,
      onStart: (path): void => {
        if (path === 'file-0.txt') isInvalid = true;
      },
    });
    const originalFetch: typeof fetch = fetch;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response: Response = await originalFetch(input, init);
        if (typeof input !== 'string' || !input.startsWith('https://cache.example/') || !isInvalid)
          return response;
        const headers: Headers = new Headers(response.headers);
        headers.set('etag', '"changed-cache"');
        return new Response(response.body, { status: response.status, headers });
      },
    );
    const sync = (): Promise<unknown> =>
      syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage: fixture.storage,
        cacheResultArchive: true,
      });
    await expect(sync()).rejects.toThrow();
    const checkpoint: ParsedDocumentSyncProgress | undefined = fixture.progress.at(-1);
    expect(checkpoint).toMatchObject({
      archiveCacheBypassed: true,
      nextArchiveEntry: 2,
    });
    expect(typeof checkpoint?.archiveDownloadIdentity).toBe('string');
    expect(await sync()).toMatchObject({ completed: true });
    expect(fixture.progress.at(-1)).toMatchObject({
      archiveIdentity: checkpoint?.archiveIdentity,
      archiveDownloadIdentity: checkpoint?.archiveDownloadIdentity,
    });
  });

  it('accepts cached Range responses with stable entity tags and changing Last-Modified metadata', async () => {
    let hasStartedSnapshot: boolean = false;
    const fixture: Fixture = await createFixture({
      cache: true,
      onStart: (path): void => {
        if (path !== 'result.zip') hasStartedSnapshot = true;
      },
    });
    const originalFetch: typeof fetch = fetch;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response: Response = await originalFetch(input, init);
        const url: string =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.startsWith('https://cache.example/')) return response;
        const headers: Headers = new Headers(response.headers);
        headers.set(
          'last-modified',
          hasStartedSnapshot ? 'Tue, 01 Oct 2024 00:00:01 GMT' : 'Tue, 01 Oct 2024 00:00:00 GMT',
        );
        return new Response(response.body, { status: response.status, headers });
      },
    );
    expect(
      await syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage: fixture.storage,
        cacheResultArchive: true,
        limits: { maxConcurrentFiles: 3, checkpointFileInterval: 4 },
      }),
    ).toMatchObject({ completed: true });
    expect(fixture.progress.at(-1)?.archiveCacheBypassed).toBe(false);
  });

  it('preserves origin Range checks when Last-Modified changes during extraction', async () => {
    let hasStartedSnapshot: boolean = false;
    const fixture: Fixture = await createFixture({
      onStart: (): void => {
        hasStartedSnapshot = true;
      },
    });
    const originalFetch: typeof fetch = fetch;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response: Response = await originalFetch(input, init);
        const headers: Headers = new Headers(response.headers);
        headers.set(
          'last-modified',
          hasStartedSnapshot ? 'Tue, 01 Oct 2024 00:00:01 GMT' : 'Tue, 01 Oct 2024 00:00:00 GMT',
        );
        return new Response(response.body, { status: response.status, headers });
      },
    );
    await expect(fixture.sync({ maxConcurrentFiles: 3 })).rejects.toThrow('HTTP resource changed');
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('falls back to the origin if cached transport changes during archive setup', async () => {
    const fixture: Fixture = await createFixture({ cache: true });
    const originalFetch: typeof fetch = fetch;
    let cacheRequests: number = 0;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response: Response = await originalFetch(input, init);
        if (
          (typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url
          ).startsWith('https://cache.example/')
        ) {
          cacheRequests += 1;
          if (cacheRequests > 2) {
            const headers: Headers = new Headers(response.headers);
            headers.set('etag', '"changed-cache"');
            return new Response(response.body, { status: response.status, headers });
          }
        }
        return response;
      },
    );
    expect(
      await syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage: fixture.storage,
        cacheResultArchive: true,
      }),
    ).toMatchObject({ completed: true });
    expect(fixture.progress.at(-1)?.archiveCacheBypassed).toBe(true);
  });

  it.each([
    ['etag', false],
    ['etag', true],
    ['http', false],
    ['http', true],
    ['network', false],
    ['network', true],
  ] as const)(
    'persists cache bypass after transport %s failure with adapter wrapping %s',
    async (mode, wrapErrors) => {
      let isInvalid: boolean = false;
      const fixture: Fixture = await createFixture({
        cache: true,
        wrapErrors,
        onStart: (path): void => {
          if (path === 'file-0.txt') isInvalid = true;
        },
      });
      const originalFetch: typeof fetch = fetch;
      vi.stubGlobal(
        'fetch',
        async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
          const response: Response = await originalFetch(input, init);
          if (
            (typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url
            ).startsWith('https://cache.example/') &&
            isInvalid
          ) {
            if (mode === 'http') return new Response(null, { status: 503 });
            if (mode === 'network') throw new Error('Cache transport unavailable');
            const headers: Headers = new Headers(response.headers);
            headers.set('etag', '"changed-cache"');
            return new Response(response.body, { status: response.status, headers });
          }
          return response;
        },
      );
      const sync = (): Promise<unknown> =>
        syncRemoteResultArchive({
          documentId: 'document',
          revisionKey: 'revision',
          jobId: 'job',
          resultUrl: 'https://archive.example/result.zip',
          storage: fixture.storage,
          cacheResultArchive: true,
        });
      await expect(sync()).rejects.toThrow();
      expect(fixture.progress.at(-1)?.archiveCacheBypassed).toBe(true);
      expect(await sync()).toMatchObject({ completed: true });
    },
  );

  it('preserves a storage failure with a cyclic cause without hanging recovery', async () => {
    const fixture: Fixture = await createFixture();
    const error: Error = new Error('Cyclic storage failure');
    error.cause = error;
    fixture.storage.writeObjectStream = (): Promise<ParsedDocumentWriteObjectResult> =>
      Promise.reject(error);
    await expect(fixture.sync()).rejects.toBe(error);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('rejects a changed sequential origin after cache bypass without an initial identity', async () => {
    const fixture: Fixture = await createFixture({ sequential: true });
    const originalFetch: typeof fetch = fetch;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const response: Response = await originalFetch(input, init);
        if (!new Headers(init?.headers).has('range')) {
          const headers: Headers = new Headers(response.headers);
          headers.set('etag', '"changed-origin"');
          return new Response(response.body, { status: response.status, headers });
        }
        return response;
      },
    );
    await expect(
      syncRemoteResultArchive({
        documentId: 'document',
        revisionKey: 'revision',
        jobId: 'job',
        resultUrl: 'https://archive.example/result.zip',
        storage: fixture.storage,
        cacheResultArchive: true,
      }),
    ).rejects.toThrow(/identity changed/);
    expect(fixture.objects.has('.knowhere-sdk/commit.json')).toBe(false);
  });

  it('persists cache bypass before extracting when the adapter has no cache capabilities', async () => {
    const fixture: Fixture = await createFixture();
    await syncRemoteResultArchive({
      documentId: 'document',
      revisionKey: 'revision',
      jobId: 'job',
      resultUrl: 'https://archive.example/result.zip',
      storage: fixture.storage,
      cacheResultArchive: true,
    });
    expect(fixture.progress[0].archiveCacheBypassed).toBe(true);
    expect(fixture.progress.at(-1)?.archiveCacheBypassed).toBe(true);
  });

  it('validates limits before resolving a remote document reference', async () => {
    const listChunks = vi.fn();
    const client: Knowhere = { documents: { listChunks } } as unknown as Knowhere;
    const fixture: Fixture = await createFixture();
    const knowledge: Knowledge = new Knowledge(client).withParsedStorage({
      storage: fixture.storage,
      limits: { maxConcurrentFiles: 0 },
    });
    await expect(knowledge.syncParsedDocument({ documentId: 'document' })).rejects.toThrow(
      /maxConcurrentFiles/,
    );
    expect(listChunks).not.toHaveBeenCalled();
  });
});
