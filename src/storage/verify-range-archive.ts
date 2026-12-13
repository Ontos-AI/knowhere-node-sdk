import { createHash, type Hash } from 'node:crypto';
import type { ReadableStreamReadResult } from 'node:stream/web';
import { Reader, ZipReader, type FileEntry, type HttpRangeReader } from '@zip.js/zip.js';
import { ParsedDocumentVerificationError } from '../errors/parsed-document-verification-error.js';
import { normalizeResultPath } from './parsed-document-storage.js';
import isSnapshotPath from './is-snapshot-path.js';

interface DirectoryRead {
  readonly start: number;
  readonly end: number;
  readonly digest: string;
  readonly actual: Hash;
}

/**
 * zip.js reads the directory first, then each local header and its compressed data.
 * Fingerprint the directory reads so a changed Range response cannot describe a
 * different ZIP from the single response that supplies every verified payload.
 */
class VerificationReader extends Reader<HttpRangeReader> {
  private readonly directory: DirectoryRead[] = [];
  private readonly checksum: Hash = createHash('sha256');
  private input?: ReadableStreamDefaultReader<Uint8Array>;

  private chunk: Uint8Array = new Uint8Array();
  private offset: number = 0;

  constructor(
    private readonly ranges: HttpRangeReader,
    private readonly signal: AbortSignal,
  ) {
    super(ranges);
    this.size = ranges.size;
  }

  start(body: ReadableStream<Uint8Array>): void {
    this.input = body.getReader();
    this.signal.addEventListener('abort', this.cancel, { once: true });
    if (this.signal.aborted) this.cancel();
  }

  override async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    this.signal.throwIfAborted();
    if (!this.input) {
      const data: Uint8Array = await this.ranges.readUint8Array(index, length);
      this.directory.push({
        start: index,
        end: index + data.length,
        digest: createHash('sha256').update(data).digest('hex'),
        actual: createHash('sha256'),
      });
      return data;
    }
    if (index < this.offset || index > this.size)
      throw new Error('Overlapping or out-of-bounds parsed ZIP entry.');
    await this.advance(index);
    const output: Uint8Array = new Uint8Array(Math.min(length, this.size - index));
    await this.advance(index + output.length, output);
    return output;
  }

  private async readChunk(): Promise<ReadableStreamReadResult<Uint8Array>> {
    if (!this.input) throw new Error('Parsed archive verification stream is not open.');
    return this.input.read();
  }

  private async advance(end: number, output?: Uint8Array): Promise<void> {
    const start: number = this.offset;
    while (this.offset < end) {
      this.signal.throwIfAborted();
      if (!this.chunk.length) {
        const next: ReadableStreamReadResult<Uint8Array> = await this.readChunk();
        this.signal.throwIfAborted();
        if (next.done) throw new Error('Truncated parsed archive during checksum verification.');
        this.chunk = next.value;
      }
      const part: Uint8Array = this.chunk.subarray(0, end - this.offset);
      this.checksum.update(part);
      for (const read of this.directory) {
        if (read.start < this.offset + part.length && read.end > this.offset)
          read.actual.update(
            part.subarray(Math.max(0, read.start - this.offset), read.end - this.offset),
          );
      }
      output?.set(part, this.offset - start);
      this.offset += part.length;
      this.chunk = this.chunk.subarray(part.length);
    }
  }

  async finish(expected: string): Promise<void> {
    await this.advance(this.size);
    if (
      this.chunk.length ||
      !(await this.readChunk()).done ||
      this.checksum.digest('hex') !== expected
    )
      throw new Error('Parsed snapshot archive checksum mismatch for extracted bytes.');
    if (this.directory.some((read) => read.actual.digest('hex') !== read.digest))
      throw new Error('Parsed ZIP directory changed during checksum verification.');
  }

  private readonly cancel = (): void => {
    void this.input?.cancel(this.signal.reason).catch((): void => undefined);
  };

  async close(): Promise<void> {
    this.signal.removeEventListener('abort', this.cancel);
    if (this.input) {
      await this.input.cancel().catch((): void => undefined);
      this.input.releaseLock();
    }
  }
}

interface Verification {
  readonly ranges: HttpRangeReader;
  readonly download: () => Promise<ReadableStream<Uint8Array>>;
  readonly signal: AbortSignal;
  readonly checksum: string;
  readonly hashes: readonly string[];
}

export default async function verifyRangeArchive(input: Verification): Promise<void> {
  const stream = new VerificationReader(input.ranges, input.signal);
  const archive = new ZipReader(stream, { useWebWorkers: false });
  try {
    const files: FileEntry[] = (await archive.getEntries()).filter(
      (entry): entry is FileEntry => !entry.directory && isSnapshotPath(entry.filename),
    );
    // Checkpoints use first appearance in directory order. The HTTP body can only
    // advance in physical order, including every occurrence of duplicate names.
    const positions: Map<string, number> = new Map();
    for (const file of files) {
      const path: string = normalizeResultPath(file.filename);
      if (!positions.has(path)) positions.set(path, positions.size);
    }
    if (positions.size !== input.hashes.length)
      throw new Error('Parsed snapshot archive entry count changed during checksum verification.');
    stream.start(await input.download());
    for (const file of files.sort((a, b) => a.offset - b.offset)) {
      const path: string = normalizeResultPath(file.filename);
      const hash: Hash = createHash('sha256');
      await file.getData(
        new WritableStream<Uint8Array>({
          write(chunk): void {
            input.signal.throwIfAborted();
            hash.update(chunk);
          },
        }),
        { signal: input.signal, checkCrc32: true, useWebWorkers: false },
      );
      const actual: string = createHash('sha256').update(path).update(hash.digest()).digest('hex');
      const position: number | undefined = positions.get(path);
      if (position === undefined || input.hashes[position] !== actual)
        throw new Error(
          'Parsed snapshot archive entry changed between extraction and checksum verification.',
        );
    }
    await stream.finish(input.checksum);
    input.signal.throwIfAborted();
  } catch (error) {
    input.signal.throwIfAborted();
    throw new ParsedDocumentVerificationError(error);
  } finally {
    await stream.close();
    await archive.close();
  }
}
