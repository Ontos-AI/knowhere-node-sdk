import { normalizeResultPath } from './parsed-document-storage.js';

export default function isSnapshotPath(path: string): boolean {
  const normalized: string = normalizeResultPath(path.replace(/\/$/, ''));
  return (
    normalized !== 'result.zip' &&
    normalized !== '.knowhere-sdk' &&
    !normalized.startsWith('.knowhere-sdk/')
  );
}
