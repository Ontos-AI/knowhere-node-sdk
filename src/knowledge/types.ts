import type { RetrievalEvidencePart } from '../types/retrieval.js';
import type { ParseParams } from '../types/params.js';
import type { Job, JobResult, JobSnapshot } from '../types/job.js';
import type { Chunk, DocumentChunkType, ParseResult } from '../types/index.js';
import type {
  KnowhereAssetStorageOptions,
  ParsedDocumentCommit,
  ParsedDocumentStorageConfig,
  ParsedDocumentReadableSnapshot,
  ParsedDocumentObjectParams,
  ParsedDocumentRevisionParams,
} from '../types/storage.js';

export type KnowledgeChunkType = DocumentChunkType;

export interface KnowledgeParseParams extends ParseParams {
  /** Optional stable local identifier for this parsed result copy. */
  localDocumentId?: string;
}

export interface LocalKnowledgeDocument {
  /** Stable local identifier used by local outline/read/grep methods. */
  localDocumentId: string;
  /** Server parse job identifier. */
  jobId: string;
  /** Server canonical document identifier when publication returned one. */
  documentId?: string;
  /** Server retrieval namespace when available. */
  namespace?: string;
  /** Original source file name from the parse manifest. */
  sourceFileName: string;
  /** Number of chunks in the locally cached parse result. */
  chunkCount: number;
  /** Chunk counts grouped by type. */
  typeCounts: Record<KnowledgeChunkType, number>;
  /** Local cache directory containing expanded Knowhere result files and assets. */
  resultDirectoryPath: string;
  /** Cache creation time. */
  createdAt: Date;
  /** Last cache write time. */
  updatedAt: Date;
}

export interface LocalKnowledgeParseResponse {
  document: LocalKnowledgeDocument;
  result: ParseResult;
  assetUrlsByFilePath?: Readonly<Record<string, string>>;
}

export interface KnowledgeAsyncParseParams extends ParseParams {
  /** Optional stable local identifier to use when this job result is cached later. */
  localDocumentId?: string;
}

export interface KnowledgeAsyncParseResponse {
  job: Job;
  localDocumentId?: string;
}

export type KnowledgeAsyncCacheStatus =
  | 'pending'
  | 'cached'
  | 'already_cached'
  | 'untracked'
  | 'not_available'
  | 'failed';

export interface KnowledgeAsyncCacheResult {
  status: KnowledgeAsyncCacheStatus;
  localDocumentId?: string;
  document?: LocalKnowledgeDocument;
  error?: string;
}

export interface KnowledgeAsyncJobStatusResponse {
  job: JobResult;
  cache: KnowledgeAsyncCacheResult;
}

export interface KnowledgeStartupRecoveryResponse {
  checkedJobs: number;
  results: KnowledgeAsyncJobStatusResponse[];
}

export interface KnowledgeLoadJobResultParams {
  jobId: string;
  verifyChecksum?: boolean;
  storageAdapter?: KnowhereAssetStorageOptions;
}

export interface KnowledgeImportJobResultParams extends KnowledgeLoadJobResultParams {
  localDocumentId?: string;
}

export interface KnowledgeJobResultResponse {
  result: ParseResult;
  assetUrlsByFilePath?: Readonly<Record<string, string>>;
}

/** @deprecated Use KnowledgeImportJobResultParams with importJobResult instead. */
export type KnowledgeCacheJobResultParams = KnowledgeImportJobResultParams;

export interface KnowledgeCacheDocumentParams {
  /** Canonical Knowhere document identifier from published retrieval results. */
  documentId: string;
  /** Optional local cache identifier to use for the localized document copy. */
  localDocumentId?: string;
}

export interface KnowledgeDocumentReference {
  /** Stable local identifier used by cached outline/read/grep methods. */
  localDocumentId?: string;
  /** Canonical Knowhere document identifier from published retrieval results. */
  documentId?: string;
  /** Server parse job identifier whose completed result should be cached before reading. */
  jobId?: string;
  /** Opaque snapshot ID for progressive archives; upstream Job Result ID for legacy results. */
  revisionKey?: string;
}

export type KnowledgeParsedStorageOptions = ParsedDocumentStorageConfig;

export interface KnowledgeSyncParsedDocumentParams extends KnowledgeDocumentReference {
  readonly signal?: AbortSignal;
  /** Optionally retain the exact source ZIP as result.zip after committing the snapshot. */
  readonly retainResultArchive?: boolean;
  /** Optionally cache the source ZIP in storage before extracting its files. */
  readonly cacheResultArchive?: boolean;
}

export interface KnowledgeSyncParsedDocumentResponse {
  /** Optional ZIP copy after commit. Bytes read are not an acknowledgement from storage. */
  readonly archiveRetention?: {
    readonly outcome: 'stored' | 'segment_deadline' | 'cancelled' | 'failed';
    readonly stage: 'download' | 'transfer' | 'checksum' | 'finalize';
    readonly bytesRead: number;
    readonly durationMs: number;
    readonly remainingMsAtStart: number;
    readonly httpStatus?: number;
  };
  /** Selected immutable descriptor; reuse revisionKey for each segmented continuation. */
  readonly snapshot?: JobSnapshot;
  documentId: string;
  revisionKey: string;
  completed: boolean;
  commit?: ParsedDocumentCommit;
}

export interface KnowledgePrepareReadableSnapshotParams {
  readonly jobId: string;
  /** Immutable snapshot ID, including when baseline and final share a Job Result ID. */
  readonly revisionKey: string;
  readonly documentId?: string;
  readonly signal?: AbortSignal;
}

export interface KnowledgePrepareReadableSnapshotResponse {
  readonly documentId: string;
  readonly revisionKey: string;
  readonly snapshot: JobSnapshot;
  readonly readable: ParsedDocumentReadableSnapshot;
}

export interface KnowledgeReadParsedDocumentObjectParams extends ParsedDocumentObjectParams {
  readonly signal?: AbortSignal;
}

export interface KnowledgeReadParsedDocumentObjectUrlsParams extends ParsedDocumentRevisionParams {
  readonly paths: readonly string[];
  readonly signal?: AbortSignal;
}

export interface KnowledgeSection {
  sectionPath: string;
  sectionTitle: string;
  sectionLevel: number;
  summary?: string;
  startChunk?: number;
  endChunk?: number;
  chunkCount: number;
  typeCounts: Record<KnowledgeChunkType, number>;
  children: KnowledgeSection[];
}

export interface KnowledgeOutline {
  document: LocalKnowledgeDocument;
  totalChunks: number;
  typeCounts: Record<KnowledgeChunkType, number>;
  sections: KnowledgeSection[];
  sectionTree: KnowledgeSection[];
  truncated?: boolean;
  continuationCursor?: string;
}

export interface KnowledgeReadParams extends KnowledgeDocumentReference {
  /** Read chunks on one original physical page from a complete local or stored snapshot. */
  sourcePageNumber?: number;
  /** Generate asset URLs while reading metadata (default true). */
  includeAssetUrls?: boolean;
  page?: number;
  pageSize?: number;
  sectionPath?: string;
  startChunk?: number;
  endChunk?: number;
  chunkId?: string;
  chunkType?: KnowledgeChunkType;
  limit?: number;
}

export interface KnowledgeReadChunk {
  position: number;
  chunkId: string;
  chunkType: KnowledgeChunkType;
  /** Content source marker. Page chunks normally expose summaries as content. */
  contentSource?: string;
  content: string;
  /** Display-safe text. For page chunks this prefers metadata.summary. */
  readableContent: string;
  sectionPath: string;
  sourceChunkPath: string;
  filePath?: string;
  assetUrl?: string;
  pageNumbers?: number[];
  metadata: Record<string, unknown>;
}

export interface KnowledgeReadResponse {
  /** Complete snapshot metadata; omitted when only a remote chunk window is available. */
  documentSummary?: KnowledgeDocumentSummary;
  document: LocalKnowledgeDocument;
  chunks: KnowledgeReadChunk[];
  nextChunk?: number;
  page?: number;
  pageSize?: number;
  totalChunks?: number;
  totalPages?: number;
}

export interface KnowledgeChunkDescriptor {
  readonly chunkId: string;
  readonly position: number;
  readonly chunkType: KnowledgeChunkType;
  readonly sectionPath: string;
  readonly sourceChunkPath: string;
  readonly pageNumbers: number[];
  readonly filePath?: string;
  /** Parser chunk identifiers explicitly embedded by this chunk, without loading either body. */
  readonly embeddedChunkIds?: readonly string[];
}

export interface KnowledgeDocumentSummary {
  readonly revisionKey: string | null;
  readonly chunkCount: number;
  readonly typeCounts: Record<KnowledgeChunkType, number>;
  readonly pageCount: number | null;
  readonly pageNumbers: number[];
  readonly hasPageAssets: boolean;
  readonly hasNativePageContent: boolean;
  readonly chunks: readonly KnowledgeChunkDescriptor[];
}

export interface KnowledgeGrepParams extends KnowledgeDocumentReference {
  pattern: string;
  continuationCursor?: string;
  isRegex?: boolean;
  isCaseSensitive?: boolean;
  maxResults?: number;
  chunkType?: KnowledgeChunkType;
  sectionPathPrefix?: string;
  contextChars?: number;
}

export interface KnowledgeGrepMatch {
  position: number;
  chunkId: string;
  chunkType: KnowledgeChunkType;
  sectionPath: string;
  sourceChunkPath: string;
  filePath?: string;
  startOffset: number;
  endOffset: number;
  snippet: string;
  /** Copied from the source chunk when the indexed chunk has page numbers. */
  pageNumbers?: number[];
}

export interface KnowledgeGrepResponse {
  document: LocalKnowledgeDocument;
  matches: KnowledgeGrepMatch[];
  scannedChunks: number;
  truncated: boolean;
  continuationCursor?: string;
}

export interface KnowledgeSearchParams {
  query: string;
  namespace?: string;
  topK?: number;
  localDocumentIds?: string[];
  useAgentic?: boolean;
}

export interface KnowledgeSearchReference {
  localDocumentId?: string;
  documentId?: string;
  chunkId?: string;
  sectionPath?: string;
  chunkType?: string;
  score?: number | null;
}

export interface KnowledgeSearchResponse {
  namespace?: string;
  query: string;
  evidence?: RetrievalEvidencePart[];
  evidenceText?: string | null;
  references: KnowledgeSearchReference[];
  results: KnowledgeSearchResult[];
  rawResponse: unknown;
}

export interface KnowledgeSearchResult {
  localDocumentId?: string;
  documentId?: string;
  chunkId?: string;
  chunkType?: string;
  content: string;
  score: number | null;
  sectionPath?: string;
  sourceFileName?: string;
}

export interface IndexedKnowledgeChunk {
  source: Chunk;
  position: number;
  chunkId: string;
  chunkType: KnowledgeChunkType;
  contentSource?: string;
  content: string;
  readableContent: string;
  sectionPath: string;
  sourceChunkPath: string;
  filePath?: string;
  assetUrl?: string;
  pageNumbers?: number[];
  metadata: Record<string, unknown>;
}
