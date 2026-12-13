import type { ResultFileChunk, StreamResultOptions } from '../types/params.js';
import { normalizeResultPath } from './parsed-document-storage.js';
import { openArchiveTransport } from './streamed-parsed-document-sync.js';

/** Pull the next decoded bytes only when the consumer advances the iterator. */
export async function* streamResultFiles(
  jobId: string,
  resultUrl: string,
  options: StreamResultOptions,
): AsyncGenerator<ResultFileChunk, void> {
  const paths = options.paths && new Set(options.paths.map(normalizeResultPath));
  if (paths?.size === 0) return;
  const seen = new Set<string>();
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const source = await openArchiveTransport({ jobId, resultUrl, signal }, null, undefined, paths);
  try {
    for await (const entry of source.entries) {
      signal.throwIfAborted();
      const selected = !paths || paths.has(entry.path);
      if (!selected && source.canSkipEntries) continue;
      if (selected) {
        if (seen.has(entry.path)) throw new Error(`Duplicate parsed result path: ${entry.path}`);
        seen.add(entry.path);
      }
      // Sequential ZIP readers must drain skipped entries to reach the next header.
      let hasBytes = false;
      for await (const bytes of entry.read()) {
        signal.throwIfAborted();
        if (selected) {
          hasBytes = true;
          yield { path: entry.path, bytes };
        }
      }
      await entry.waitForRead?.();
      signal.throwIfAborted();
      if (selected && !hasBytes) yield { path: entry.path, bytes: new Uint8Array() };
    }
  } finally {
    controller.abort();
    await source.close();
  }
}
