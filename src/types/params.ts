import type { ReadStream } from 'fs';
import type { KnowhereAssetStorageOptions } from './storage.js';
import type { DocumentDirectoryReadyEvent } from './document.js';
import type { JobEnrichmentFailedEvent } from './job.js';

/**
 * Parsing model options
 */
export type ParsingModel = 'base' | 'advanced';

/**
 * Document type options
 */
export type DocType = 'auto' | 'pdf' | 'docx' | 'txt' | 'md';

/**
 * Parsing configuration parameters
 */
export interface ParsingParams {
  /** Parsing model to use (default: 'base') */
  model?: ParsingModel;
  /** Enable OCR for scanned documents (default: false) */
  ocrEnabled?: boolean;
  /** Knowledge base directory */
  kbDir?: string;
  /** Document type hint (default: 'auto') */
  docType?: DocType;
  /** Enable smart title parsing (default: false) */
  smartTitleParse?: boolean;
  /** Generate image summaries (default: false) */
  summaryImage?: boolean;
  /** Generate table summaries (default: false) */
  summaryTable?: boolean;
  /** Generate text summaries (default: false) */
  summaryTxt?: boolean;
  /** Additional fragment description */
  addFragDesc?: string;
}

/**
 * Webhook events accepted by the job creation API, including legacy notifications.
 */
export type WebhookEventType =
  | 'job.parsed'
  | 'job.completed'
  | 'job.failed'
  | 'job.enrichment.completed'
  | DocumentDirectoryReadyEvent['event']
  | JobEnrichmentFailedEvent['event'];

/**
 * Webhook configuration
 */
export interface WebhookConfig {
  /** Webhook URL for job notifications */
  url: string;
  /** Select a nonempty list to override the server's default notifications. */
  events?: readonly WebhookEventType[];
}

/**
 * Per-provider BYOK credentials and routing overrides.
 */
export interface LlmProviderConfig {
  /** Provider API key */
  apiKey?: string;
  /** Model identifier */
  model?: string;
  /** Provider base URL override */
  baseUrl?: string;
}

/**
 * Per-channel model ids that share root apiKey / baseUrl.
 */
export interface LlmModelsConfig {
  /** Text / planning model id */
  text?: string;
  /** Vision / VLM model id */
  vision?: string;
}

/**
 * Bring-your-own-key LLM configuration.
 *
 * Flat root (`apiKey` / `model` / `baseUrl`) applies to both channels.
 * Use `models` for different model ids on the same endpoint, or `text` /
 * `vision` objects for different provider endpoints.
 */
export interface LlmConfig {
  /** Default provider API key (with model/models + baseUrl) */
  apiKey?: string;
  /** Default model for both channels (overridden by models.*) */
  model?: string;
  /** Default OpenAI-compatible base URL */
  baseUrl?: string;
  /** Per-channel model ids sharing root apiKey / baseUrl */
  models?: LlmModelsConfig;
  /** Text / chat credentials (replaces root for text) */
  text?: LlmProviderConfig;
  /** Vision / VLM credentials (replaces root for vision) */
  vision?: LlmProviderConfig;
}

/**
 * Client-provided display metadata copied onto the published document.
 */
export type DocumentMetadata = Record<string, unknown>;

/**
 * Job creation parameters
 */
export interface CreateJobParams {
  /** Source type: 'file' for upload, 'url' for remote document */
  sourceType: 'file' | 'url';
  /** Source URL (required if sourceType is 'url') */
  sourceUrl?: string;
  /** File name (required if sourceType is 'file') */
  fileName?: string;
  /** Optional custom data identifier */
  dataId?: string;
  /** Retrieval namespace for the canonical document */
  namespace?: string;
  /** Existing document identifier for Demo Catalog and legacy publishers. */
  documentId?: string;
  /** Existing document exempted from duplicate admission when creating its replacement. */
  replacesDocumentId?: string;
  /** Display metadata to copy onto the published document */
  documentMetadata?: DocumentMetadata;
  /** Parsing configuration */
  parsingParams?: ParsingParams;
  /** Bring-your-own-key LLM credentials for this job */
  llmConfig?: LlmConfig;
  /** Webhook configuration */
  webhook?: WebhookConfig;
}

/**
 * File upload parameters
 */
export interface UploadParams {
  /** File to upload (path, Buffer, Stream, or Uint8Array) */
  file: string | Buffer | ReadStream | Uint8Array;
  /** Upload progress callback */
  onProgress?: (progress: UploadProgress) => void;
  /** Abort signal for cancellation */
  signal?: AbortSignal;
}

/**
 * Wait options for polling
 */
export interface WaitOptions {
  /** Polling interval in milliseconds (default: 10000) */
  pollInterval?: number;
  /** Maximum wait time in milliseconds (default: 1800000 = 30 minutes) */
  pollTimeout?: number;
  /** Progress callback */
  onProgress?: (status: PollProgress) => void;
  /** Abort signal for cancellation */
  signal?: AbortSignal;
}

/**
 * Load options for result parsing
 */
export interface LoadOptions {
  /** Whether to verify ZIP checksum (default: true) */
  verifyChecksum?: boolean;
}

export interface StreamResultOptions {
  /** Exact archive paths. Omit to read every published file in archive order. */
  readonly paths?: readonly string[];
  readonly signal?: AbortSignal;
}

/** One piece of a file. Consecutive pieces with the same path belong to that file. */
export interface ResultFileChunk {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * High-level parse parameters
 */
export interface ParseParams {
  /** Source URL (mutually exclusive with file) */
  url?: string;
  /** File to parse (path, Buffer, Stream, or Uint8Array) */
  file?: string | Buffer | ReadStream | Uint8Array;
  /** File name (auto-inferred for file paths and fs.ReadStream with a path) */
  fileName?: string;
  /** Parsing model (default: 'base') */
  model?: ParsingModel;
  /** Enable OCR (default: false) */
  ocr?: boolean;
  /** Document type hint */
  docType?: DocType;
  /** Enable smart title parsing */
  smartTitleParse?: boolean;
  /** Generate image summaries */
  summaryImage?: boolean;
  /** Generate table summaries */
  summaryTable?: boolean;
  /** Generate text summaries */
  summaryTxt?: boolean;
  /** Custom data identifier */
  dataId?: string;
  /** Retrieval namespace for the canonical document */
  namespace?: string;
  /** Existing document identifier for Demo Catalog and legacy publishers. */
  documentId?: string;
  /** Existing document exempted from duplicate admission when creating its replacement. */
  replacesDocumentId?: string;
  /** Display metadata to copy onto the published document */
  documentMetadata?: DocumentMetadata;
  /** Additional fragment description */
  addFragDesc?: string;
  /** Knowledge base directory */
  kbDir?: string;
  /** Polling interval in milliseconds */
  pollInterval?: number;
  /** Maximum wait time in milliseconds */
  pollTimeout?: number;
  /** Whether to verify ZIP checksum (default: true) */
  verifyChecksum?: boolean;
  /**
   * Optional asset storage adapter used to copy parsed media and page citation
   * assets into application-owned storage before the result is returned.
   */
  storageAdapter?: KnowhereAssetStorageOptions;
  /** Bring-your-own-key LLM credentials for this parse */
  llmConfig?: LlmConfig;
  /** Webhook configuration */
  webhook?: WebhookConfig;
  /** Upload progress callback */
  onUploadProgress?: (progress: UploadProgress) => void;
  /** Poll progress callback */
  onPollProgress?: (status: PollProgress) => void;
  /** Abort signal */
  signal?: AbortSignal;
}

/**
 * Upload progress information
 */
export interface UploadProgress {
  /** Bytes uploaded */
  loaded: number;
  /** Total bytes (may be undefined for streams) */
  total?: number;
  /** Upload percentage (0-100) */
  percent: number;
}

/**
 * Polling progress information
 */
export interface PollProgress {
  /** Current job status */
  status: import('./job.js').JobStatus;
  /** Elapsed time in seconds */
  elapsedSeconds: number;
  /** Current job result */
  jobResult: import('./job.js').JobResult;
}
