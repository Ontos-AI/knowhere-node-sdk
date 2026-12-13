import { KnowhereError } from './base.js';

/** Verification of the complete pinned ZIP failed before publishing its commit. */
export class ParsedDocumentVerificationError extends KnowhereError {
  readonly code = 'ARCHIVE_VERIFICATION_FAILED' as const;

  constructor(readonly cause: unknown) {
    super('Parsed snapshot entry changed or archive checksum verification failed.');
    this.name = 'ParsedDocumentVerificationError';
  }
}
