import { BaseResource } from './base.js';
import type {
  Job,
  JobResult,
  JobSnapshotDelivery,
  JobSnapshotObjectAccess,
  JobSnapshotObjectAccessBatch,
} from '../types/job.js';
import type {
  CreateJobParams,
  UploadParams,
  WaitOptions,
  LoadOptions,
  ResultFileChunk,
  StreamResultOptions,
} from '../types/params.js';
import type { ParseResult } from '../types/result.js';
import {
  mergeDocumentMetadataDefaults,
  NODE_SDK_DOCUMENT_METADATA_DEFAULTS,
} from '../lib/document-metadata.js';
import { uploadFile } from '../lib/upload.js';
import { pollJobStatus } from '../lib/polling.js';
import { parseResult } from '../lib/result-parser.js';
import { enrichJobResult, enrichParseResult } from '../lib/utils.js';
import { InvalidStateError, NotFoundError } from '../errors/index.js';

/**
 * Jobs resource for managing parsing jobs
 */
export class Jobs extends BaseResource {
  private pendingUploadJobs = new Map<string, Job>();

  /**
   * Create a new parsing job.
   *
   * Auto-attaches `documentMetadata.createdByClient` / `clientVersion` for
   * OSS telemetry. Caller-provided metadata keys win; defaults fill gaps only.
   */
  async create(params: CreateJobParams): Promise<Job> {
    const documentMetadata = mergeDocumentMetadataDefaults(
      NODE_SDK_DOCUMENT_METADATA_DEFAULTS,
      params.documentMetadata,
    );
    const job = await this.httpClient.post<Job>(this.endpoint('/jobs'), {
      ...params,
      documentMetadata,
    });
    if (job.uploadUrl) {
      this.pendingUploadJobs.set(job.jobId, job);
    }
    return job;
  }

  /**
   * Get job status
   */
  async get(jobId: string, options?: { readonly signal?: AbortSignal }): Promise<JobResult> {
    const jobResult = options
      ? await this.httpClient.get<JobResult>(this.endpoint(`/jobs/${jobId}`), {
          signal: options.signal,
        })
      : await this.httpClient.get<JobResult>(this.endpoint(`/jobs/${jobId}`));
    enrichJobResult(jobResult);
    return jobResult;
  }

  /** Obtain the immutable inventory; historical snapshots may not support object delivery. */
  async getSnapshotDelivery(
    jobId: string,
    snapshotId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<JobSnapshotDelivery> {
    return this.httpClient.get<JobSnapshotDelivery>(
      this.endpoint(
        `/jobs/${encodeURIComponent(jobId)}/snapshots/${encodeURIComponent(snapshotId)}/readable`,
      ),
      { signal: options?.signal },
    );
  }

  /** Resolve a fresh authorized capability for one exact immutable inventory member. */
  async getSnapshotObjectAccess(
    jobId: string,
    snapshotId: string,
    path: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<JobSnapshotObjectAccess> {
    return this.httpClient.get<JobSnapshotObjectAccess>(
      this.endpoint(
        `/jobs/${encodeURIComponent(jobId)}/snapshots/${encodeURIComponent(snapshotId)}/objects`,
      ),
      { params: { path }, signal: options?.signal },
    );
  }

  /** Resolve fresh authorized capabilities for up to 200 unique immutable inventory members. */
  async getSnapshotObjectsAccess(
    jobId: string,
    snapshotId: string,
    paths: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<JobSnapshotObjectAccessBatch> {
    return this.httpClient.post<JobSnapshotObjectAccessBatch>(
      this.endpoint(
        `/jobs/${encodeURIComponent(jobId)}/snapshots/${encodeURIComponent(snapshotId)}/objects/access`,
      ),
      { paths },
      { signal: options?.signal },
    );
  }

  /** Download capability bytes without forwarding API authentication to the object origin. */
  async downloadSnapshotObject(
    access: JobSnapshotObjectAccess,
    options?: { readonly signal?: AbortSignal },
  ): Promise<Uint8Array> {
    return this.httpClient.download(access.downloadUrl, { signal: options?.signal });
  }

  /**
   * Upload file for a job
   */
  async upload(jobOrId: string | Job, params: UploadParams): Promise<void> {
    const response = this.resolveUploadJob(jobOrId);

    if (!response.uploadUrl) {
      throw new NotFoundError(
        'Upload URL not available for this job. Pass the Job object returned from create() or a direct upload URL string.',
      );
    }

    // Upload file to presigned URL
    await uploadFile(this.httpClient, response.uploadUrl, params.file, {
      headers: response.uploadHeaders,
      onProgress: params.onProgress,
      signal: params.signal,
    });

    this.pendingUploadJobs.delete(response.jobId);
  }

  /**
   * Wait until the initial parsed result is searchable or the job fails.
   */
  async wait(jobId: string, options?: WaitOptions): Promise<JobResult> {
    return pollJobStatus(this.httpClient, jobId, options);
  }

  /**
   * Materialize a complete parse result in memory. Use streamResult for large results.
   */
  async load(jobResultOrIdOrUrl: JobResult | string, options?: LoadOptions): Promise<ParseResult> {
    const jobResult = await this.resolveLoadJobResult(jobResultOrIdOrUrl);
    const result = await parseResult(this.httpClient, this.getResultUrl(jobResult), options);
    return enrichParseResult(result, jobResult);
  }

  /** Consume files incrementally. Only treat the result as complete after iteration succeeds. */
  async *streamResult(
    jobResultOrIdOrUrl: JobResult | string,
    options: StreamResultOptions = {},
  ): AsyncGenerator<ResultFileChunk, void> {
    options.signal?.throwIfAborted();
    const job = await this.resolveLoadJobResult(jobResultOrIdOrUrl, options.signal);
    const resultUrl = this.getResultUrl(job);
    const { streamResultFiles } = await import('../storage/stream-result-files.js');
    yield* streamResultFiles(job.jobId, resultUrl, options);
  }

  private getResultUrl(job: JobResult): string {
    if (!job.isDone) {
      throw new Error(`Job ${job.jobId} is not done yet (status: ${job.status})`);
    }
    if (!job.resultUrl) throw new NotFoundError('Result URL not available');
    return job.resultUrl;
  }

  private isHttpUrl(value: string): boolean {
    return /^https?:\/\//i.test(value);
  }

  private resolveUploadJob(jobOrId: string | Job): Job {
    if (typeof jobOrId !== 'string') {
      if (jobOrId.uploadUrl) {
        this.pendingUploadJobs.set(jobOrId.jobId, jobOrId);
      }
      return jobOrId;
    }

    if (this.isHttpUrl(jobOrId)) {
      return {
        jobId: 'direct-upload-url',
        status: 'waiting-file',
        sourceType: 'file',
        createdAt: new Date(0),
        uploadUrl: jobOrId,
      };
    }

    const cachedJob = this.pendingUploadJobs.get(jobOrId);
    if (cachedJob) {
      return cachedJob;
    }

    throw new InvalidStateError(
      `Upload URL not available for job ${jobOrId}. Pass the Job object returned from create() or a direct upload URL string.`,
    );
  }

  private async resolveLoadJobResult(
    jobResultOrIdOrUrl: JobResult | string,
    signal?: AbortSignal,
  ): Promise<JobResult> {
    if (typeof jobResultOrIdOrUrl !== 'string') {
      enrichJobResult(jobResultOrIdOrUrl);
      return jobResultOrIdOrUrl;
    }

    if (this.isHttpUrl(jobResultOrIdOrUrl)) {
      return {
        jobId: 'direct-result-url',
        status: 'done',
        sourceType: 'file',
        createdAt: new Date(0),
        resultUrl: jobResultOrIdOrUrl,
        resultUrlExpiresAt: new Date(0),
        isTerminal: true,
        isDone: true,
        isFailed: false,
      };
    }

    return signal ? this.get(jobResultOrIdOrUrl, { signal }) : this.get(jobResultOrIdOrUrl);
  }
}
