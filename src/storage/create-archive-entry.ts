import type { FileEntry } from '@zip.js/zip.js';
import { normalizeResultPath } from './parsed-document-storage.js';
import type { ArchiveEntry } from './streamed-parsed-document-sync.js';

interface ArchiveEntryRead {
  readonly body: ReadableStream<Uint8Array>;
  readonly completed: Promise<void>;
}

/** Read a central-directory entry with bounded buffering and await decoder cleanup. */
export default function createArchiveEntry(
  entry: FileEntry,
  signal: AbortSignal | undefined,
  producers: Set<Promise<void>>,
): ArchiveEntry {
  let entryRead: ArchiveEntryRead | undefined;
  return {
    path: normalizeResultPath(entry.filename),
    contentLength: entry.uncompressedSize,
    read: (): ReadableStream<Uint8Array> => {
      entryRead = readEntry(entry, signal, producers);
      return entryRead.body;
    },
    waitForRead: (): Promise<void> => entryRead?.completed ?? Promise.resolve(),
  };
}

function readEntry(
  entry: FileEntry,
  signal: AbortSignal | undefined,
  producers: Set<Promise<void>>,
): ArchiveEntryRead {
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
