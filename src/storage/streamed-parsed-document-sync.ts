import type { ReadableStreamReadResult } from 'node:stream/web';
import { createHash, type Hash } from 'crypto';
import type { JobSnapshot } from '../types/job.js';
import { ValidationError } from '../errors/index.js';
import { ArchiveCacheTransportError } from './archive-cache-transport-error.js';
import { prepareCachedArchive } from './parsed-document-archive-cache.js';
import {
  HttpRangeReader,
  ZipReader,
  type CreateReadableOptions,
  type FileEntry,
  type HttpOptions,
} from '@zip.js/zip.js';

import type { KnowledgeSyncParsedDocumentResponse } from '../knowledge/types.js';
import type {
  ParsedDocumentCommit,
  ParsedDocumentStorage,
  ParsedDocumentStorageLimits,
  ParsedDocumentSyncProgress,
  ParsedDocumentWriteObjectStreamParams,
} from '../types/storage.js';
import {
  inferContentTypeFromPath,
  normalizeResultPath,
  parsedDocumentCommitPath,
  readParsedDocumentCommit,
} from './parsed-document-storage.js';

export interface ArchiveEntry {
  readonly path: string;
  readonly contentLength?: number;
  readonly read: () => ReadableStream<Uint8Array>;
  readonly waitForRead?: () => Promise<void>;
}

interface RangeEntryRead {
  readonly body: ReadableStream<Uint8Array>;
  readonly completed: Promise<void>;
}

export interface ArchiveSource {
  readonly signal?: AbortSignal;
  readonly readArchive?: () => ReadableStream<Uint8Array>;
  readonly canSkipEntries: boolean;
  readonly identity: string;
  readonly downloadIdentity: string;
  readonly archiveCacheBypassed?: boolean;
  readonly isCached?: boolean;
  readonly verifyArchiveChecksum?: (entryHashes: readonly string[]) => Promise<void>;
  readonly entries: AsyncIterable<ArchiveEntry> | Iterable<ArchiveEntry>;
  readonly close: () => Promise<void>;
}

export interface StreamedSyncParams {
  readonly snapshot?: JobSnapshot;
  readonly documentId: string;
  readonly revisionKey: string;
  readonly jobId: string;
  readonly resultUrl: string;
  readonly storage: ParsedDocumentStorage;
  readonly limits?: ParsedDocumentStorageLimits;
  readonly signal?: AbortSignal;
  readonly retainResultArchive?: boolean;
  readonly cacheResultArchive?: boolean;
  readonly verifyRevision?: () => Promise<void>;
}

/** Copies bounded streams concurrently and checkpoints only the contiguous successful prefix. */
export async function syncRemoteResultArchive(
  params: StreamedSyncParams,
): Promise<KnowledgeSyncParsedDocumentResponse> {
  params.signal?.throwIfAborted();
  validateArchiveSyncLimits(params.limits);
  const startedAt: number = Date.now();
  const maxEntries: number = params.limits?.maxEntriesPerSync ?? 100;
  const deadlineMs: number = params.limits?.archiveSyncDeadlineMs ?? 120_000;
  const checkpointFileInterval: number = params.limits?.checkpointFileInterval ?? 1;
  const checkpointIntervalMs: number = params.limits?.checkpointIntervalMs ?? 2_000;
  const controller: AbortController = new AbortController();
  const deadline: AbortSignal = AbortSignal.timeout(deadlineMs);
  const signal: AbortSignal = AbortSignal.any([
    controller.signal,
    deadline,
    ...(params.signal ? [params.signal] : []),
  ]);
  const openingParams: StreamedSyncParams = { ...params, signal };
  const previous: ParsedDocumentSyncProgress | null = await params.storage.readSyncProgress(params);
  const openedSource: ArchiveSource = await openArchive(openingParams, previous);
  // A validated cache can support Range even when its unchanged origin cannot.
  // Keep the directory identity while the sequential reader verifies every saved hash.
  const source: ArchiveSource =
    !openedSource.canSkipEntries &&
    previous?.archiveIdentity &&
    previous.archiveDownloadIdentity === openedSource.downloadIdentity
      ? { ...openedSource, identity: previous.archiveIdentity }
      : openedSource;
  // A transport error must also interrupt sinks that are waiting for capacity,
  // before they consume the entry stream and can observe its failure.
  const transferParams: StreamedSyncParams = {
    ...openingParams,
    signal: source.signal ?? signal,
  };
  const archiveDownloadIdentity: string | undefined = source.isCached
    ? source.downloadIdentity
    : previous?.archiveDownloadIdentity;
  const concurrency: number = source.canSkipEntries ? (params.limits?.maxConcurrentFiles ?? 1) : 1;
  const nextEntry: number =
    previous?.status === 'completed' ? 0 : (previous?.nextArchiveEntry ?? 0);
  const entryHashes: string[] = [];
  const successfulHashes: Map<number, string> = new Map();
  const running: Set<Promise<void>> = new Set();
  const paths: Set<string> = new Set();
  let entryIndex: number = 0;
  let startedEntries: number = 0;
  let successfulEntries: number = 0;
  let checkpointEntry: number = nextEntry;
  let checkpointAt: number = Date.now();
  let hasPersistedCheckpoint: boolean =
    previous?.status === 'running' &&
    previous.archiveIdentity === source.identity &&
    previous.pinnedRevisionKey === params.revisionKey;
  let failure: Error | undefined;
  let archiveCacheBypassed: boolean | undefined = source.archiveCacheBypassed;

  async function flushProgress(
    isSegmentBoundary: boolean,
    isRecovering: boolean = false,
  ): Promise<void> {
    let contiguousEntry: number = checkpointEntry;
    while (successfulHashes.has(contiguousEntry)) {
      entryHashes[contiguousEntry] = successfulHashes.get(contiguousEntry)!;
      contiguousEntry += 1;
    }
    if (contiguousEntry === checkpointEntry && (checkpointEntry > 0 || hasPersistedCheckpoint))
      return;
    await params.storage.writeSyncProgress(
      {
        documentId: params.documentId,
        revisionKey: params.revisionKey,
        pinnedRevisionKey: params.revisionKey,
        snapshotChecksum: params.snapshot?.checksum,
        upstreamJobResultId: params.snapshot?.jobResultId,
        archiveIdentity: source.identity,
        archiveDownloadIdentity,
        archiveCacheBypassed,
        archiveEntryHashes: entryHashes.slice(0, contiguousEntry),
        nextArchiveEntry: contiguousEntry,
        status: 'running',
        updatedAt: new Date().toISOString(),
      },
      { signal: isRecovering ? undefined : signal, isSegmentBoundary },
    );
    for (let index: number = checkpointEntry; index < contiguousEntry; index += 1)
      successfulHashes.delete(index);
    checkpointEntry = contiguousEntry;
    successfulEntries = successfulHashes.size;
    checkpointAt = Date.now();
    hasPersistedCheckpoint = true;
  }

  function startEntry(entry: ArchiveEntry, index: number): void {
    const task: Promise<void> = copyEntry(transferParams, entry)
      .then(
        (hash: string): void => {
          successfulHashes.set(index, hash);
          successfulEntries += 1;
        },
        (error: unknown): void => {
          if (failure === undefined)
            failure = error instanceof Error ? error : new Error(String(error));
          controller.abort(error);
        },
      )
      .finally((): void => {
        running.delete(task);
      });
    running.add(task);
  }

  async function drainEntries(): Promise<void> {
    await Promise.all(running);
    if (failure !== undefined) throw failure;
    signal.throwIfAborted();
  }

  try {
    if (previous?.snapshotChecksum && previous.snapshotChecksum !== params.snapshot?.checksum)
      throw new Error('Parsed snapshot checksum changed within one generation.');
    if (
      previous?.upstreamJobResultId &&
      previous.upstreamJobResultId !== params.snapshot?.jobResultId
    )
      throw new Error('Parsed snapshot upstream revision changed within one generation.');
    if (previous?.archiveIdentity && previous.archiveIdentity !== source.identity) {
      throw new Error('Parsed result archive identity changed; start a new revision.');
    }
    if (previous?.pinnedRevisionKey && previous.pinnedRevisionKey !== params.revisionKey) {
      throw new Error('Parsed result revision changed while resuming archive sync.');
    }
    if (params.snapshot && previous?.status === 'completed') {
      const committed: ParsedDocumentCommit | null = await readParsedDocumentCommit(params);
      if (committed) {
        if (source.verifyArchiveChecksum) {
          await source.verifyArchiveChecksum(previous.archiveEntryHashes ?? []);
        } else {
          await verifyArchiveChecksum(
            params,
            source.downloadIdentity,
            previous.archiveEntryHashes ?? [],
            params.retainResultArchive,
          );
        }
        return {
          documentId: params.documentId,
          revisionKey: params.revisionKey,
          snapshot: params.snapshot,
          completed: true,
          commit: committed,
        };
      }
    }
    // Pin identity before the first potentially large entry starts. A timeout
    // with zero completed entries must still hand off a durable generation.
    await flushProgress(true);
    for await (const entry of source.entries) {
      if (failure !== undefined) throw failure;
      signal.throwIfAborted();
      if (paths.has(entry.path)) throw new Error(`Duplicate parsed result path: ${entry.path}`);
      paths.add(entry.path);
      if (entryIndex < nextEntry) {
        const previousHash: string | undefined = previous?.archiveEntryHashes?.[entryIndex];
        if (!previousHash) throw new Error('Parsed archive checkpoint is missing an entry hash.');
        if (
          !source.canSkipEntries &&
          (await copyEntry(transferParams, entry, true)) !== previousHash
        )
          throw new Error('Parsed result archive entry changed while resuming.');
        entryHashes.push(previousHash);
        entryIndex += 1;
        continue;
      }
      if (
        startedEntries > 0 &&
        (startedEntries >= maxEntries || Date.now() - startedAt >= deadlineMs)
      ) {
        await drainEntries();
        await flushProgress(true);
        return {
          documentId: params.documentId,
          revisionKey: params.revisionKey,
          snapshot: params.snapshot,
          completed: false,
        };
      }
      if (
        successfulEntries >= checkpointFileInterval ||
        Date.now() - checkpointAt >= checkpointIntervalMs
      ) {
        await drainEntries();
        await flushProgress(false);
      }
      startEntry(entry, entryIndex);
      entryIndex += 1;
      startedEntries += 1;
      if (running.size >= concurrency) await Promise.race(running);
    }
    await drainEntries();
    await flushProgress(true);
    await validateRequiredObjects(params, paths);
    if (params.snapshot && source.canSkipEntries)
      if (source.verifyArchiveChecksum) await source.verifyArchiveChecksum(entryHashes);
      else await verifyArchiveChecksum(params, source.downloadIdentity, entryHashes);
    await params.verifyRevision?.();
    signal.throwIfAborted();
    const commit: ParsedDocumentCommit = {
      snapshotId: params.snapshot?.snapshotId,
      jobResultId: params.snapshot?.jobResultId,
      checksum: params.snapshot?.checksum,
      stage: params.snapshot?.stage,
      version: 1,
      documentId: params.documentId,
      revisionKey: params.revisionKey,
      source: 'resultZip',
      committedAt: new Date().toISOString(),
    };
    await params.storage.writeObject({
      documentId: params.documentId,
      revisionKey: params.revisionKey,
      path: parsedDocumentCommitPath,
      body: Buffer.from(JSON.stringify(commit, null, 2)),
      contentType: 'application/json; charset=utf-8',
    });
    await params.storage.writeSyncProgress(
      {
        documentId: params.documentId,
        revisionKey: params.revisionKey,
        pinnedRevisionKey: params.revisionKey,
        snapshotChecksum: params.snapshot?.checksum,
        upstreamJobResultId: params.snapshot?.jobResultId,
        archiveIdentity: source.identity,
        archiveDownloadIdentity,
        archiveCacheBypassed,
        archiveEntryHashes: entryHashes,
        nextArchiveEntry: entryIndex,
        status: 'completed',
        updatedAt: new Date().toISOString(),
      },
      { signal, isSegmentBoundary: true },
    );
    if (params.retainResultArchive && !source.isCached) {
      try {
        await retainArchive(transferParams, source.downloadIdentity);
      } catch {
        /* Optional archive retention never invalidates a committed snapshot. */
      }
    }
    return {
      documentId: params.documentId,
      revisionKey: params.revisionKey,
      completed: true,
      snapshot: params.snapshot,
      commit,
    };
  } catch (error) {
    controller.abort(error);
    await Promise.all(running);
    const hasCacheTransportFailure: boolean =
      isArchiveCacheTransportFailure(error) || isArchiveCacheTransportFailure(failure);
    if (hasCacheTransportFailure) archiveCacheBypassed = true;
    const hasReachedSegmentDeadline: boolean =
      deadline.aborted &&
      !params.signal?.aborted &&
      (failure === deadline.reason || error === deadline.reason);
    if (hasReachedSegmentDeadline) {
      // Active writers have settled. Persist only their contiguous prefix before
      // handing off; a failed checkpoint remains an error rather than success.
      await flushProgress(true, true);
      return {
        documentId: params.documentId,
        revisionKey: params.revisionKey,
        snapshot: params.snapshot,
        completed: false,
      };
    }
    await flushProgress(true, true).catch((): void => undefined);
    if (hasCacheTransportFailure) {
      await persistArchiveCacheBypass(
        { ...params, signal: undefined },
        {
          documentId: params.documentId,
          revisionKey: params.revisionKey,
          pinnedRevisionKey: params.revisionKey,
          snapshotChecksum: params.snapshot?.checksum,
          upstreamJobResultId: params.snapshot?.jobResultId,
          archiveIdentity: source.identity,
          archiveDownloadIdentity,
          archiveEntryHashes: entryHashes.slice(0, checkpointEntry),
          nextArchiveEntry: checkpointEntry,
          status: 'running',
          updatedAt: new Date().toISOString(),
        },
      ).catch((): void => undefined);
    }
    throw failure ?? error;
  } finally {
    controller.abort();
    await Promise.all(running);
    await source.close();
  }
}

function isArchiveCacheTransportFailure(error: unknown): boolean {
  const causes: Set<Error> = new Set();
  let current: unknown = error;
  while (current instanceof Error && !causes.has(current)) {
    if (current instanceof ArchiveCacheTransportError) return true;
    causes.add(current);
    current = current.cause;
  }
  return false;
}

/** Validate configuration before job lookup, download, or storage writes. */
export function validateArchiveSyncLimits(limits: ParsedDocumentStorageLimits | undefined): void {
  const names: readonly (keyof ParsedDocumentStorageLimits)[] = [
    'maxEntriesPerSync',
    'archiveSyncDeadlineMs',
    'maxConcurrentFiles',
    'checkpointFileInterval',
    'checkpointIntervalMs',
  ];
  for (const name of names) {
    const value: number | undefined = limits?.[name];
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0))
      throw new ValidationError(`${name} must be a positive safe integer.`);
  }
}

async function copyEntry(
  params: StreamedSyncParams,
  entry: ArchiveEntry,
  isVerification: boolean = false,
): Promise<string> {
  const hash = createHash('sha256');
  const body: ReadableStream<Uint8Array> = entry.read().pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller): void {
        params.signal?.throwIfAborted();
        hash.update(chunk);
        controller.enqueue(chunk);
      },
    }),
  );
  if (isVerification)
    await body.pipeTo(new WritableStream<Uint8Array>(), { signal: params.signal });
  else
    await writeStream(params.storage, {
      documentId: params.documentId,
      revisionKey: params.revisionKey,
      path: entry.path,
      body,
      contentType: inferContentTypeFromPath(entry.path),
      contentLength: entry.contentLength,
      signal: params.signal,
    });
  await entry.waitForRead?.();
  return createHash('sha256').update(entry.path).update(hash.digest()).digest('hex');
}

async function openArchive(
  params: StreamedSyncParams,
  previous: ParsedDocumentSyncProgress | null,
): Promise<ArchiveSource> {
  const prepared: Awaited<ReturnType<typeof prepareCachedArchive>> | undefined =
    params.cacheResultArchive
      ? await prepareCachedArchive({
          ...params,
          archiveCacheBypassed: previous?.archiveCacheBypassed,
          onBypass: async (): Promise<void> => {
            await persistArchiveCacheBypass(params, previous);
          },
        })
      : undefined;
  try {
    return await openArchiveTransport(params, previous, prepared);
  } catch (error) {
    if (!prepared?.isCached) throw error;
    params.signal?.throwIfAborted();
    const bypass: ParsedDocumentSyncProgress = await persistArchiveCacheBypass(params, previous);
    return openArchive({ ...params, cacheResultArchive: false }, bypass);
  }
}

async function persistArchiveCacheBypass(
  params: StreamedSyncParams,
  previous: ParsedDocumentSyncProgress | null,
): Promise<ParsedDocumentSyncProgress> {
  const progress: ParsedDocumentSyncProgress = {
    ...(previous?.status === 'completed' ? {} : previous),
    documentId: params.documentId,
    revisionKey: params.revisionKey,
    pinnedRevisionKey: params.revisionKey,
    snapshotChecksum: params.snapshot?.checksum,
    upstreamJobResultId: params.snapshot?.jobResultId,
    archiveDownloadIdentity: previous?.archiveDownloadIdentity,
    archiveCacheBypassed: true,
    status: 'running',
    updatedAt: new Date().toISOString(),
  };
  await params.storage.writeSyncProgress(progress, { signal: params.signal });
  return progress;
}

/** Abort decoder inputs before waiting for their output-stream cleanup. */
class AbortableHttpRangeReader extends HttpRangeReader {
  constructor(
    url: string,
    options: HttpOptions,
    private readonly controller: AbortController,
  ) {
    super(url, options);
  }

  override createReadable(options?: CreateReadableOptions): ReadableStream<Uint8Array> {
    const reader: ReadableStreamDefaultReader<Uint8Array> = super
      .createReadable(options)
      .getReader();
    const cancellation: AbortController = this.controller;
    return new ReadableStream<Uint8Array>(
      {
        async pull(output): Promise<void> {
          try {
            const chunk: ReadableStreamReadResult<Uint8Array> = await reader.read();
            if (chunk.done) {
              reader.releaseLock();
              output.close();
            } else output.enqueue(chunk.value);
          } catch (error) {
            cancellation.abort(error);
            reader.releaseLock();
            output.error(error);
          }
        },
        async cancel(reason: unknown): Promise<void> {
          try {
            await reader.cancel(reason);
          } finally {
            reader.releaseLock();
          }
        },
      },
      { highWaterMark: 0 },
    );
  }

  override async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    try {
      return await super.readUint8Array(index, length);
    } catch (error) {
      this.controller.abort(error);
      throw error;
    }
  }
}

export type ArchiveReadParams = Pick<
  StreamedSyncParams,
  'jobId' | 'resultUrl' | 'signal' | 'snapshot'
>;

export async function openArchiveTransport(
  params: StreamedSyncParams | ArchiveReadParams,
  previous: ParsedDocumentSyncProgress | null,
  prepared: Awaited<ReturnType<typeof prepareCachedArchive>> | undefined,
  selectedPaths?: ReadonlySet<string>,
): Promise<ArchiveSource> {
  const resultUrl: string = prepared?.resultUrl ?? params.resultUrl;
  const archiveCacheBypassed: boolean | undefined =
    prepared?.archiveCacheBypassed ?? previous?.archiveCacheBypassed;
  // Probe with GET, then cancel ignored Range responses before a reader can buffer them.
  let probe: Response = await fetch(resultUrl, {
    headers: { Range: 'bytes=0-0' },
    signal: params.signal,
  });
  if (!probe.ok) {
    await probe.body?.cancel();
    throw new Error(`Parsed result download failed (HTTP ${probe.status}).`);
  }
  if (prepared) probe = prepared.validateResponse(probe);
  const identity: string =
    prepared?.downloadIdentity ?? createDownloadIdentity(params.jobId, probe);
  const supportsRange: boolean = probe.status === 206 && probe.headers.has('content-range');
  await probe.body?.cancel();
  if (!supportsRange) {
    const { openSequentialArchive } = await import('./sequential-parsed-document-archive.js');
    const source: ArchiveSource = await openSequentialArchive(
      { ...params, resultUrl },
      identity,
      prepared?.isCached ? prepared.validateResponse : undefined,
    );
    return { ...source, archiveCacheBypassed };
  }
  // Isolate setup failure from the document signal so cached setup can still fall back.
  const rangeController: AbortController = new AbortController();
  const rangeSignal: AbortSignal = params.signal
    ? AbortSignal.any([params.signal, rangeController.signal])
    : rangeController.signal;
  const options: HttpOptions = {
    forceRangeRequests: true,
    preventHeadRequest: true,
    // Cached reads already pin a strong ETag and exact lengths; CDN timestamps can drift.
    checkResourceChanges: !prepared?.isCached,
    fetch: async (input, init): Promise<Response> => {
      try {
        let response: Response;
        try {
          response = await fetch(input, { ...init, signal: rangeSignal });
        } catch (error) {
          rangeSignal.throwIfAborted();
          if (prepared?.isCached)
            throw new ArchiveCacheTransportError(
              'Parsed result archive cache transport unavailable.',
            );
          throw error;
        }
        if (prepared?.isCached) return prepared.validateResponse(response);
        if (response.status !== 206) {
          const error: Error = new Error(
            `Parsed result Range request failed (HTTP ${response.status}).`,
          );
          rangeController.abort(error);
          await response.body?.cancel(error).catch((): void => undefined);
          throw error;
        }
        return prepared ? prepared.validateResponse(response) : response;
      } catch (error) {
        // zip.js can open a response before a decoder has started reading it.
        // Abort here rather than waiting for the reader's pull to fail.
        rangeController.abort(error);
        throw error;
      }
    },
  };
  const reader = new ZipReader(new AbortableHttpRangeReader(resultUrl, options, rangeController), {
    useWebWorkers: false,
    checkCrc32: true,
  });
  const producers: Set<Promise<void>> = new Set();
  try {
    const entries = await reader.getEntries();
    const files: FileEntry[] = entries.filter(
      (entry): entry is FileEntry => !entry.directory && isSnapshotPath(entry.filename),
    );
    const archiveIdentity: string = createHash('sha256')
      .update(identity)
      .update(
        JSON.stringify(
          files.map((entry) => [entry.filename, entry.uncompressedSize, entry.signature]),
        ),
      )
      .digest('hex');
    // Deduplication compares decoded bytes. Only fetch bodies the reader requested.
    const canonicalFiles: readonly FileEntry[] = await deduplicateArchiveEntries(
      selectedPaths
        ? files.filter((file) => selectedPaths.has(normalizeResultPath(file.filename)))
        : files,
      rangeSignal,
    );
    return {
      signal: rangeSignal,
      identity: previous?.archiveIdentity === identity ? identity : archiveIdentity,
      downloadIdentity: identity,
      archiveCacheBypassed,
      isCached: prepared?.isCached,
      verifyArchiveChecksum:
        prepared?.isCached && 'storage' in params
          ? (entryHashes: readonly string[]): Promise<void> =>
              verifyArchiveChecksum(
                { ...params, resultUrl },
                identity,
                entryHashes,
                false,
                prepared.validateResponse,
              )
          : undefined,
      canSkipEntries: previous?.archiveIdentity !== identity,
      entries: (function* (): Generator<ArchiveEntry> {
        for (const entry of canonicalFiles) {
          let entryRead: RangeEntryRead | undefined;
          yield {
            path: normalizeResultPath(entry.filename),
            contentLength: entry.uncompressedSize,
            read: (): ReadableStream<Uint8Array> => {
              entryRead = readRangeEntry(entry, rangeSignal, producers);
              return entryRead.body;
            },
            waitForRead: (): Promise<void> => entryRead?.completed ?? Promise.resolve(),
          };
        }
      })(),
      close: async (): Promise<void> => {
        // zip.js closes stream output before getData finishes its own cleanup.
        await Promise.all(producers);
        await reader.close();
      },
    };
  } catch (error) {
    rangeController.abort(error);
    await reader.close();
    throw error;
  }
}

/** Repeated ZIP names are safe only after their decoded bytes match. Preserve
 * the original directory identity so prefixes saved before the duplicate resume. */
async function deduplicateArchiveEntries(
  entries: readonly FileEntry[],
  signal: AbortSignal,
): Promise<readonly FileEntry[]> {
  const canonical: Map<string, FileEntry> = new Map();
  const hashes: Map<FileEntry, string> = new Map();
  const readHash = async (entry: FileEntry): Promise<string> => {
    const existing: string | undefined = hashes.get(entry);
    if (existing !== undefined) return existing;
    const hash: Hash = createHash('sha256');
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk): void {
          signal.throwIfAborted();
          hash.update(chunk);
        },
      }),
      { signal, checkCrc32: true, useWebWorkers: false },
    );
    const result: string = hash.digest('hex');
    hashes.set(entry, result);
    return result;
  };
  for (const entry of entries) {
    signal.throwIfAborted();
    const path: string = normalizeResultPath(entry.filename);
    const existing: FileEntry | undefined = canonical.get(path);
    if (existing === undefined) {
      canonical.set(path, entry);
      continue;
    }
    if (
      existing.uncompressedSize !== entry.uncompressedSize ||
      (await readHash(existing)) !== (await readHash(entry))
    )
      throw new Error(`Duplicate parsed result path: ${path}`);
  }
  return [...canonical.values()];
}

function readRangeEntry(
  entry: FileEntry,
  signal: AbortSignal | undefined,
  producers: Set<Promise<void>>,
): RangeEntryRead {
  let streamController: TransformStreamDefaultController<Uint8Array> | undefined;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    start(controller): void {
      streamController = controller;
    },
  });
  // Interrupt the owned output even when decoder cleanup still holds its writable lock.
  const cancelOutput = (): void => {
    streamController?.error(signal?.reason);
  };
  signal?.addEventListener('abort', cancelOutput, { once: true });
  if (signal?.aborted) cancelOutput();
  // The producer and sink run together. The TransformStream applies sink backpressure.
  const completed: Promise<void> = entry
    .getData(stream.writable, { signal, checkCrc32: true, useWebWorkers: false })
    .then((): void => undefined);
  const producer: Promise<void> = completed
    .catch((error: unknown): void => {
      // Controller errors reach the sink even while zip.js owns the writable lock.
      streamController?.error(error);
    })
    .finally((): void => {
      signal?.removeEventListener('abort', cancelOutput);
      producers.delete(producer);
    });
  producers.add(producer);
  return { body: stream.readable, completed };
}

async function writeStream(
  storage: ParsedDocumentStorage,
  params: ParsedDocumentWriteObjectStreamParams,
): Promise<void> {
  if (storage.writeObjectStream) {
    try {
      await storage.writeObjectStream(params);
    } catch (error) {
      await params.body.cancel(error).catch((): void => undefined);
      throw error;
    }
    return;
  }
  const parts: Uint8Array[] = [];
  for await (const part of params.body) {
    params.signal?.throwIfAborted();
    parts.push(part);
  }
  await storage.writeObject({ ...params, body: Buffer.concat(parts) });
}

async function validateRequiredObjects(
  params: StreamedSyncParams,
  paths: ReadonlySet<string>,
): Promise<void> {
  const required: Set<string> = new Set(['manifest.json', 'chunks.json']);
  for (const path of required)
    if (!paths.has(path)) throw new Error(`Required parsed result file missing: ${path}`);
  const manifestObject = await params.storage.readObject({ ...params, path: 'manifest.json' });
  const chunksObject = await params.storage.readObject({ ...params, path: 'chunks.json' });
  if (!manifestObject || !chunksObject)
    throw new Error('Required parsed result manifest.json or chunks.json was not persisted.');
  const manifest: unknown = JSON.parse(Buffer.from(manifestObject.body).toString('utf8'));
  const payload: unknown = JSON.parse(Buffer.from(chunksObject.body).toString('utf8'));
  if (!isRecord(manifest)) throw new Error('Invalid parsed result manifest.json.');
  const manifestJobId: unknown = manifest.job_id ?? manifest.jobId;
  if (manifestJobId !== params.jobId)
    throw new Error('Parsed result manifest job identity differs from the pinned job.');
  const manifestRevision: unknown = manifest.job_result_id ?? manifest.jobResultId;
  if (
    params.snapshot &&
    manifestRevision !== undefined &&
    manifestRevision !== params.snapshot.jobResultId
  )
    throw new Error('Parsed result manifest revision differs from the snapshot upstream revision.');
  const chunks: unknown = Array.isArray(payload)
    ? payload
    : isRecord(payload)
      ? payload.chunks
      : undefined;
  if (!Array.isArray(chunks)) throw new Error('Invalid parsed result chunks.json.');
  if (isRecord(manifest.files))
    for (const path of Object.values(manifest.files))
      if (typeof path === 'string') required.add(normalizeResultPath(path));
  for (const chunk of chunks as unknown[]) {
    if (!isRecord(chunk)) throw new Error('Invalid parsed result chunk.');
    const metadata: unknown = chunk.metadata;
    const chunkType: unknown = chunk.type ?? chunk.chunk_type ?? chunk.chunkType;
    const filePath: unknown =
      chunk.file_path ??
      chunk.filePath ??
      (isRecord(metadata) ? (metadata.file_path ?? metadata.filePath) : undefined) ??
      (chunkType === 'image' || chunkType === 'table' ? chunk.path : undefined);
    if (typeof filePath === 'string') required.add(normalizeResultPath(filePath));
    if (!isRecord(metadata)) continue;
    const pageAssets: unknown = metadata.page_assets ?? metadata.pageAssets;
    if (!Array.isArray(pageAssets)) continue;
    for (const asset of pageAssets as unknown[])
      if (isRecord(asset)) {
        const ref: unknown = asset.artifact_ref ?? asset.artifactRef;
        if (typeof ref === 'string') required.add(normalizeResultPath(ref));
      }
  }
  for (const path of required)
    if (!paths.has(path)) throw new Error(`Required parsed result file missing: ${path}`);
}

async function verifyArchiveChecksum(
  params: StreamedSyncParams,
  identity: string,
  expectedEntryHashes: readonly string[],
  retainResultArchive = false,
  validateResponse?: (response: Response) => Response,
): Promise<void> {
  const { openSequentialArchive } = await import('./sequential-parsed-document-archive.js');
  const source: ArchiveSource = await openSequentialArchive(params, identity, validateResponse);
  let entryIndex: number = 0;
  const verifiedEntryHashes: Map<string, string> = new Map();
  try {
    for await (const entry of source.entries) {
      const hash = createHash('sha256');
      for await (const part of entry.read()) {
        params.signal?.throwIfAborted();
        hash.update(part);
      }
      const entryHash: string = createHash('sha256')
        .update(entry.path)
        .update(hash.digest())
        .digest('hex');
      const existingHash: string | undefined = verifiedEntryHashes.get(entry.path);
      if (existingHash !== undefined) {
        if (existingHash !== entryHash)
          throw new Error(`Duplicate parsed result path: ${entry.path}`);
        continue;
      }
      if (expectedEntryHashes[entryIndex] !== entryHash)
        throw new Error(
          'Parsed snapshot archive entry changed between extraction and checksum verification.',
        );
      verifiedEntryHashes.set(entry.path, entryHash);
      entryIndex += 1;
    }
    if (entryIndex !== expectedEntryHashes.length)
      throw new Error('Parsed snapshot archive entry count changed during checksum verification.');
    // The sequential source verifies SHA-256 of the very bytes it extracted.
    // Retain those same verified compressed bytes; a new HTTP response is not proof.
    if (retainResultArchive && source.readArchive) {
      try {
        await writeStream(params.storage, {
          documentId: params.documentId,
          revisionKey: params.revisionKey,
          path: 'result.zip',
          body: source.readArchive(),
          contentType: 'application/zip',
          signal: params.signal,
        });
      } catch {
        /* Optional archive retention never invalidates a committed snapshot. */
      }
    }
  } finally {
    await source.close();
  }
}

async function retainArchive(params: StreamedSyncParams, expectedIdentity: string): Promise<void> {
  if (params.snapshot) {
    const progress: ParsedDocumentSyncProgress | null =
      await params.storage.readSyncProgress(params);
    await verifyArchiveChecksum(params, expectedIdentity, progress?.archiveEntryHashes ?? [], true);
    return;
  }
  const response: Response = await fetch(params.resultUrl, { signal: params.signal });
  if (!response.ok || !response.body)
    throw new Error(`Optional archive download failed (HTTP ${response.status}).`);
  if (createDownloadIdentity(params.jobId, response) !== expectedIdentity) {
    await response.body.cancel();
    throw new Error('Optional result archive identity changed.');
  }
  await writeStream(params.storage, {
    documentId: params.documentId,
    revisionKey: params.revisionKey,
    path: 'result.zip',
    body: response.body,
    contentType: 'application/zip',
    signal: params.signal,
  });
}

export function isSnapshotPath(path: string): boolean {
  const normalized: string = normalizeResultPath(path.replace(/\/$/, ''));
  return (
    normalized !== 'result.zip' &&
    normalized !== '.knowhere-sdk' &&
    !normalized.startsWith('.knowhere-sdk/')
  );
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createDownloadIdentity(jobId: string, response: Response): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        jobId,
        response.headers.get('etag'),
        response.headers.get('last-modified'),
        response.headers.get('content-range')?.split('/').at(-1) ??
          response.headers.get('content-length'),
      ]),
    )
    .digest('hex');
}
