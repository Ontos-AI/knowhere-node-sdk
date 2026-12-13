import { createHash } from 'crypto';
import { addAbortSignal, Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { mkdtemp, open, rm, type FileHandle } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { crc32 } from 'zlib';
import { ZipReader, Reader, type FileEntry } from '@zip.js/zip.js';
import Parse from 'unzipper/lib/parse.js';
import type { Entry as SequentialEntry } from 'unzipper';
import { ParsedDocumentArchiveError } from '../errors/parsed-document-archive-error.js';
import createArchiveEntry from './create-archive-entry.js';
import { normalizeResultPath } from './parsed-document-storage.js';
import {
  isSnapshotPath,
  createDownloadIdentity,
  type ArchiveSource,
  type ArchiveEntry,
  type ArchiveReadParams,
} from './streamed-parsed-document-sync.js';

interface SequentialEntryChecksum {
  readonly checksum: number;
  readonly size: number;
}

export async function openSequentialArchive(
  params: ArchiveReadParams,
  identity: string,
  validateResponse?: (response: Response) => Response,
): Promise<ArchiveSource> {
  // Cached verification streams the entire pinned object through its Range validator.
  let response: Response = await fetch(params.resultUrl, {
    signal: params.signal,
    headers: validateResponse ? { Range: 'bytes=0-' } : undefined,
  });
  if (!response.ok || !response.body)
    throw new Error(`Parsed result download failed (HTTP ${response.status}).`);
  if (validateResponse) response = validateResponse(response);
  else if (createDownloadIdentity(params.jobId, response) !== identity) {
    await response.body.cancel();
    throw new Error('Parsed result archive identity changed before sequential download.');
  }
  const body: ReadableStream<Uint8Array> | null = response.body;
  if (!body) throw new Error('Parsed result download returned an empty body.');
  let directory: string;
  try {
    directory = await mkdtemp(join(tmpdir(), 'knowhere-sync-'));
  } catch (error) {
    await body.cancel();
    throw new ParsedDocumentArchiveError(error);
  }
  let file: FileHandle;
  try {
    file = await open(join(directory, 'archive.zip'), 'w+');
  } catch (error) {
    await body.cancel();
    await rm(directory, { recursive: true, force: true });
    throw new ParsedDocumentArchiveError(error);
  }
  const input: Readable = Readable.fromWeb(body);
  const parser = Parse({ forceStream: true });
  const checksums: Map<string, SequentialEntryChecksum[]> = new Map();
  const producers = new Set<Promise<void>>();
  let archiveSize: number = 0;
  const archiveHash = createHash('sha256');
  // unzipper extracts sequentially, but does not verify CRCs. Spool compressed bytes to disk
  // for a central-directory check after extraction, including entries with data descriptors.
  const spool: Transform = new Transform({
    transform(chunk: Buffer, _encoding, callback): void {
      archiveSize += chunk.length;
      archiveHash.update(chunk);
      void file.writeFile(chunk).then(
        (): void => {
          callback(null, chunk);
        },
        (error: Error): void => {
          callback(new ParsedDocumentArchiveError(error));
        },
      );
    },
  });
  // unzipper emits a separate stream per entry. Destroying the parser alone
  // leaves a consumer waiting forever for the rest of a truncated entry.
  const entryFailure = new AbortController();
  const failEntry = (error: Error): void => entryFailure.abort(error);
  parser.on('error', failEntry);
  // The spool must keep receiving bytes when a deferred size requires the ZIP directory.
  spool.pipe(parser);
  const completed: Promise<void> = pipeline(input, spool, { signal: params.signal });
  void completed.catch((error: Error): void => {
    failEntry(error);
    parser.destroy(error);
  });
  return {
    identity,
    downloadIdentity: identity,
    canSkipEntries: false,
    readArchive: (): ReadableStream<Uint8Array> => {
      let position: number = 0;
      return new ReadableStream<Uint8Array>({
        async pull(controller): Promise<void> {
          params.signal?.throwIfAborted();
          if (position >= archiveSize) {
            controller.close();
            return;
          }
          const body: Uint8Array = new Uint8Array(Math.min(65_536, archiveSize - position));
          const { bytesRead } = await file.read(body, 0, body.length, position);
          if (bytesRead !== body.length) throw new Error('Truncated verified archive spool.');
          position += bytesRead;
          controller.enqueue(body);
        },
      });
    },
    entries: (async function* (): AsyncGenerator<ArchiveEntry> {
      let needsDirectory: boolean = false;
      for await (const value of parser) {
        const entry: SequentialEntry = value as SequentialEntry;
        // A streamed ZIP64 descriptor holds two 64-bit sizes. The sequential
        // decoder consumes only 32-bit sizes and can mistake payload bytes for
        // signatures. Use the existing disk copy for this entry and its suffix.
        if ((entry.vars.flags & 0x08) !== 0 && entry.extra.compressedSize !== undefined) {
          needsDirectory = true;
          spool.unpipe(parser);
          spool.resume();
          break;
        }
        if (entry.type === 'Directory' || !isSnapshotPath(entry.path)) {
          await addAbortSignal(entryFailure.signal, entry.autodrain()).promise();
          continue;
        }
        const path: string = normalizeResultPath(entry.path);
        yield {
          path,
          contentLength:
            !(entry.vars.flags & 0x08) &&
            'uncompressedSize' in entry.vars &&
            typeof entry.vars.uncompressedSize === 'number'
              ? entry.vars.uncompressedSize
              : undefined,
          read: (): ReadableStream<Uint8Array> => {
            let checksum: number = 0;
            let size: number = 0;
            // The Web stream counts chunks by default. Do not reuse a byte-based
            // Node high-water mark as the number of queued decompressed chunks.
            return (
              Readable.toWeb(entry, {
                strategy: { highWaterMark: 1 },
              }) as ReadableStream<Uint8Array>
            ).pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller): void {
                  checksum = crc32(chunk, checksum);
                  size += chunk.length;
                  controller.enqueue(chunk);
                },
                flush(): void {
                  const entries: SequentialEntryChecksum[] = checksums.get(path) ?? [];
                  entries.push({ checksum, size });
                  checksums.set(path, entries);
                },
              }),
              { signal: entryFailure.signal },
            );
          },
        };
      }
      await completed;
      if (params.snapshot && archiveHash.digest('hex') !== params.snapshot.checksum)
        throw new Error('Parsed snapshot archive checksum mismatch for extracted bytes.');
      const reader = new ZipReader(new DiskArchiveReader(file, archiveSize), {
        useWebWorkers: false,
      });
      try {
        const files = (await reader.getEntries()).filter(
          (entry): entry is FileEntry => !entry.directory && isSnapshotPath(entry.filename),
        );
        params.signal?.throwIfAborted();
        for (const entry of files) {
          const candidates: SequentialEntryChecksum[] | undefined = checksums.get(
            normalizeResultPath(entry.filename),
          );
          const index: number =
            candidates?.findIndex(
              (actual: SequentialEntryChecksum): boolean =>
                actual.checksum === entry.signature && actual.size === entry.uncompressedSize,
            ) ?? -1;
          if (index >= 0) {
            candidates?.splice(index, 1);
            continue;
          }
          if (!needsDirectory)
            throw new Error(`Invalid parsed result ZIP checksum or size: ${entry.filename}`);
          yield createArchiveEntry(entry, params.signal, producers);
        }
        if ([...checksums.values()].some((entries) => entries.length > 0))
          throw new Error('Parsed result ZIP directory does not match sequential entries.');
      } finally {
        await Promise.all(producers);
        await reader.close();
      }
    })(),
    close: async (): Promise<void> => {
      input.destroy();
      spool.destroy();
      parser.destroy();
      await completed.catch((): void => undefined);
      try {
        await file.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}

class DiskArchiveReader extends Reader<FileHandle> {
  constructor(
    private readonly file: FileHandle,
    size: number,
  ) {
    super(file);
    this.size = size;
  }
  override async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    const body: Uint8Array = new Uint8Array(length);
    const { bytesRead } = await this.file.read(body, 0, length, index);
    if (bytesRead !== length) throw new Error('Truncated parsed result ZIP.');
    return body;
  }
}
