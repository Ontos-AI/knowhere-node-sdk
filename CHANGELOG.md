# Changelog

## 3.1.3

### Patch Changes

- [#156](https://github.com/Ontos-AI/knowhere-node-sdk/pull/156) [`919d8a1`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/919d8a1ba480346ca4e423169f93969d11d0586f) Thanks [@suguanYang](https://github.com/suguanYang)! - Report optional ZIP retention separately from successful document synchronization. Include the stage, bytes read, elapsed time and remaining segment budget without exposing storage keys or signed links.

## 3.1.2

### Patch Changes

- [#154](https://github.com/Ontos-AI/knowhere-node-sdk/pull/154) [`5419cbf`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/5419cbfafcda8134934aa571f416932c65260adf) Thanks [@suguanYang](https://github.com/suguanYang)! - Verify Range-backed snapshots without writing the entire ZIP to temporary disk. Preserve checkpoint, directory, CRC and SHA-256 checks during resume and validate optional archive retention.

## 3.1.1

### Patch Changes

- [#152](https://github.com/Ontos-AI/knowhere-node-sdk/pull/152) [`4eb22fa`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/4eb22fa60d738c145940d99c2f53ceb77f018658) Thanks [@suguanYang](https://github.com/suguanYang)! - Read ZIP64 data descriptors from the archive directory so streamed results and resumed snapshot synchronization can finish integrity checks without loading the whole archive into memory.

## 3.1.0

### Minor Changes

- [#150](https://github.com/Ontos-AI/knowhere-node-sdk/pull/150) [`50a80a1`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/50a80a1bb2c4e9375580688a87eb6cca11ca0c4e) Thanks [@suguanYang](https://github.com/suguanYang)! - Add `jobs.streamResult()` to read selected result files incrementally with cancellation support. Existing `jobs.load()` calls keep returning a complete parse result.

## 3.0.0

### Major Changes

- [#149](https://github.com/Ontos-AI/knowhere-node-sdk/pull/149) [`b56d01c`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/b56d01c3a51cf4cbc66b861f953965daf2bcc88d) Thanks [@suguanYang](https://github.com/suguanYang)! - Remove `jobs.retryEnhancement`. New ingestion jobs complete once their initial result is searchable. Progressive PDF and PPTX jobs expose one frozen baseline snapshot. Historical baseline and final snapshots remain readable by ID.

  Use `replacesDocumentId` to submit a private replacement job with a new document ID. Read integer directory versions through `documents.getStructure` and explicitly select `job.enrichment.failed` in `webhook.events` to receive per-attempt failure notifications.

### Minor Changes

- [#147](https://github.com/Ontos-AI/knowhere-node-sdk/pull/147) [`d76ac72`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/d76ac72228894a1668903cdc954626d04288544e) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Type audio/video time-range citations: `TimeRange` and optional `timeRanges` on retrieval sources and referenced chunks, plus transcript chunk metadata (`timeRanges`, `speakers`, `media`, `sourceKind`).

## 2.8.1

### Patch Changes

- [#144](https://github.com/Ontos-AI/knowhere-node-sdk/pull/144) [`6a1c3ae`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/6a1c3aec38c54aa155c36c72c7738ae3d1a46abb) Thanks [@suguanYang](https://github.com/suguanYang)! - Interrupt active archive transfers at the segment deadline, persist the contiguous completed prefix, and return a resumable pending result. Caller cancellation and checkpoint failures remain errors.

  Validate duplicate ZIP resource names before starting uploads. Reuse byte-identical resources after SHA-256 verification and reject conflicting resources without partial writes.

  Keep canonical resource hashes consistent during immutable snapshot checksum verification while validating every physical ZIP entry's CRC and size.

- [#146](https://github.com/Ontos-AI/knowhere-node-sdk/pull/146) [`4f92970`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/4f929704a1e7ea401403d4774465a76bcdf91b92) Thanks [@suguanYang](https://github.com/suguanYang)! - Preserve complete pinned asset paths when DOCX image names contain nested brackets or Markdown link targets contain parentheses. Keep missing-origin and integrity validation in place before publishing a readable snapshot.

  Persist the archive identity and zero-entry checkpoint before the first resource starts, so a first-entry deadline retains its immutable generation for the next invocation.

## 2.8.0

### Minor Changes

- [#142](https://github.com/Ontos-AI/knowhere-node-sdk/pull/142) [`691a029`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/691a029886afbdbf78883eadf1da8f63cee1569d) Thanks [@suguanYang](https://github.com/suguanYang)! - Add bounded physical-page reads and complete snapshot summaries for local and stored parsed snapshots. Select chunks before rich normalization and asset URL hydration, preserve physical pages and chunk identity, and expose a body-free document index with explicit embedded ownership for progressive readers. Add `knowledge.getDocumentSummary(reference)` to load the complete verified metadata index independently of rich chunk construction, table/image files, navigation bodies, and asset URL generation; remote-only references require a prepared or synchronized snapshot.

- [#142](https://github.com/Ontos-AI/knowhere-node-sdk/pull/142) [`691a029`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/691a029886afbdbf78883eadf1da8f63cee1569d) Thanks [@suguanYang](https://github.com/suguanYang)! - Add revision- and namespace-fenced initial directory reads without downloading document assets or triggering retrieval enhancement.

- [#142](https://github.com/Ontos-AI/knowhere-node-sdk/pull/142) [`691a029`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/691a029886afbdbf78883eadf1da8f63cee1569d) Thanks [@suguanYang](https://github.com/suguanYang)! - Add durable readable snapshot preparation and authenticated, pinned image access before full image replication completes. Prefer certified local image replicas and keep archive checkpoints, completeness validation, and full-copy commits independent from the readable marker.

  Batch selected image URL capabilities through the immutable snapshot API, avoiding one API authorization request per page. Expose `getParsedDocumentObjectUrls` for authorized application resource readers without reading image bodies.

## 2.7.1

### Patch Changes

- [#138](https://github.com/Ontos-AI/knowhere-node-sdk/pull/138) [`bccb2a4`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/bccb2a47b6d9b2e5a46fc59c1e82eba8c2e97c79) Thanks [@suguanYang](https://github.com/suguanYang)! - Cancel all Range reads and owned decoder output streams when an archive read fails or synchronization is aborted. This prevents cache validation failures from waiting indefinitely on decoder cleanup, preserves contiguous checkpoints and cache bypass for retry, and reports non-206 cache responses with their HTTP status.

  Abort invalid prefetched Range responses before a decoder reads them, and propagate archive transport cancellation to storage adapters waiting for capacity. Preserve cached-setup fallback and retry checkpoints.

  Tag beta releases with the checked-out source commit when the workflow dispatch ref differs from the selected build ref.

  Recheck cancellation after waiting for reader-pointer publication and metadata verification, and between final/current pointer writes. Cancelled ordinary and progressive synchronization calls cannot start later pointer writes or return a completed response.

## 2.7.0

### Minor Changes

- [#139](https://github.com/Ontos-AI/knowhere-node-sdk/pull/139) [`16cc319`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/16cc319eb9b851f0e4e2404f63cd5e5972ad3619) Thanks [@suguanYang](https://github.com/suguanYang)! - Expose progressive job enhancement state, immutable baseline/final snapshot descriptors, and enhancement retry. Synchronize retained snapshot generations with independent checkpoints, archive SHA-256 validation, preserved historical reads, and a durable current-reader pointer that advances after commit.

  Bind copied entries and retained archives to SHA-256-verified compressed bytes, reject uncommitted pins, recover optional archive retention, and advance ordinary reads after a later full-mode reparse.

  Declare physical source-page coordinates and original ingestion revision identity on retrieval results and references so citations can follow enrichment independently of changing chunk identifiers.

  Keep ordinary reads on the current original ingestion when a superseded progressive or full Job finishes synchronizing late, while preserving explicitly pinned historical reads. Serialize current-pointer publication across clients sharing a storage adapter.

## 2.6.0

### Minor Changes

- [#136](https://github.com/Ontos-AI/knowhere-node-sdk/pull/136) [`f8c489e`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/f8c489ec0b4f15ddca2e9087f5c17f4e62d8cc1d) Thanks [@suguanYang](https://github.com/suguanYang)! - Add bounded concurrent Range archive extraction, count/time checkpoint batching,
  stream content lengths and storage entity tags, and optional source ZIP caching
  with persistent fallback and immutable transport validation. Preserve sequential
  streaming, existing storage adapters, archive order, and checkpoint identities.

## 2.5.0

### Minor Changes

- [#134](https://github.com/Ontos-AI/knowhere-node-sdk/pull/134) [`3ff3196`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/3ff31960868c08126e94cd41eadc3cd4bc982c48) Thanks [@suguanYang](https://github.com/suguanYang)! - Stream remote parsed-document ZIP entries into storage without loading a full ParseResult. Add optional stream sinks, resumable entry checkpoints, bounded sync batches, cancellation, revision/archive validation, and optional exact ZIP retention. Preserve result-relative object paths and commit markers. Extract existing ParseResult snapshots lazily without duplicate asset buffers. Servers without Range support use a sequential reader and temporary disk for final ZIP integrity validation.

## 2.4.2

### Patch Changes

- [#132](https://github.com/Ontos-AI/knowhere-node-sdk/pull/132) [`c47e6a2`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/c47e6a2ac680be600ed73289c3a2e3f699c838eb) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Align `ConnectTo.relation` with the API schema: add `embedded_by` (and reserved relation values), `targetDocumentId`, and `position`. Drop unused `score`/`keywords` fields that the API no longer emits.

## 2.4.1

### Patch Changes

- [#130](https://github.com/Ontos-AI/knowhere-node-sdk/pull/130) [`f6c22b1`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/f6c22b19810995699dfaf584db6263e3a8e00f34) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Mark evidenceText as deprecated and always empty. Consume evidence instead.

## 2.4.0

### Minor Changes

- [#128](https://github.com/Ontos-AI/knowhere-node-sdk/pull/128) [`88fa97e`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/88fa97e4d3e444d2b45e32e6cf18ced6531970a2) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Expose composed retrieval `evidence` for agents and keep `results` as placeholder debug chunks. Local `knowhere_search` now returns that evidence as MCP text/image content.

## 2.3.0

### Minor Changes

- [#126](https://github.com/Ontos-AI/knowhere-node-sdk/pull/126) [`2a58e9e`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/2a58e9eab41671603f0ebe5788ef977dd4e91772) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Add `includeDocumentIds` to retrieval queries so callers can restrict one request to an explicit document set. Empty arrays are preserved on the wire; omitted means unrestricted; exclusions still win.

## 2.2.0

### Minor Changes

- [#123](https://github.com/Ontos-AI/knowhere-node-sdk/pull/123) [`ff5a803`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/ff5a80352b53b3286f4bd4f068a8a4a826179292) Thanks [@suguanYang](https://github.com/suguanYang)! - Add optional BYOK `llmConfig` on job create, parse, and retrieval query so callers can supply per-request text/vision provider credentials.

### Patch Changes

- [#125](https://github.com/Ontos-AI/knowhere-node-sdk/pull/125) [`f158e98`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/f158e98caca37bd46a54887c8a6eb22ccaa40a60) Thanks [@suguanYang](https://github.com/suguanYang)! - Copy source-chunk `pageNumbers` onto `knowledge.grepChunks` matches so clients can label citations without a follow-up `readChunks` call.

- [#124](https://github.com/Ontos-AI/knowhere-node-sdk/pull/124) [`2276c77`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/2276c7744f4c9bc78674a16bd4d8ce145e7b1c7f) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Omit unset `useAgentic` in `Knowledge.search` so the API map-nav default applies instead of forcing classic retrieval.

- [#122](https://github.com/Ontos-AI/knowhere-node-sdk/pull/122) [`5d9d54d`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/5d9d54d119c21fae51640df0754a51874655b648) Thanks [@suguanYang](https://github.com/suguanYang)! - Auto-attach official `created_by_client` / `client_version` document metadata on job creates so OSS telemetry can attribute client mix. Caller-provided metadata still wins.

## 2.1.3

### Patch Changes

- [#113](https://github.com/Ontos-AI/knowhere-node-sdk/pull/113) [`cebe98a`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/cebe98ad6dd997b481e0a4536c3fb26ef4594cfb) Thanks [@suguanYang](https://github.com/suguanYang)! - Read committed parsed-storage result objects concurrently after validating the commit marker.

## 2.1.2

### Patch Changes

- [#115](https://github.com/Ontos-AI/knowhere-node-sdk/pull/115) [`8b7ccca`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/8b7cccaadef54396dcfece2c2ba260e3bf0c20ec) Thanks [@suguanYang](https://github.com/suguanYang)! - Replace the SDK parsed-document storage adapter with a result-relative object interface and store committed parsed results as expanded Knowhere result files (`manifest.json`, `chunks.json`, optional sidecars, and assets) instead of SDK-specific paged snapshots.

  Remove `assetUrlPolicy` from `knowledge.readChunks` and the MCP `knowhere_read_chunks` schema. SDK remote chunk reads now always request asset URLs from Knowhere, return those remote asset URLs directly on storage misses, and only rewrite asset URLs to storage object URLs when a configured parsed storage already has the corresponding object.

## 2.1.1

### Patch Changes

- [#111](https://github.com/Ontos-AI/knowhere-node-sdk/pull/111) [`5577c2d`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/5577c2de974a5425e048e36da0a2ca5885743c75) Thanks [@suguanYang](https://github.com/suguanYang)! - Preserve page citation asset descriptors only in chunk metadata, remove the deprecated SDK-side page citation asset generation options, and split local-cache/server-safe result handling into explicit `knowledge.parseToLocalCache(...)`, `knowledge.importJobResult(...)`, and `knowledge.loadJobResult(...)` methods.

- [#111](https://github.com/Ontos-AI/knowhere-node-sdk/pull/111) [`2d006ae`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/2d006ae8e21db6e1a27e88c91f1a250da7e1f541) Thanks [@suguanYang](https://github.com/suguanYang)! - Move parsed document reads to a storage-first SDK model with remote chunk fallback.

  Adds parsed snapshot storage types, `knowledge.withParsedStorage(...)`,
  `knowledge.syncParsedDocument(...)`, paged `readChunks(...)` display params,
  durable asset URL hardening, bounded remote grep/outline fallback, and explicit
  disk parsed storage for MCP cache-directory usage.

## 2.0.0

### Major Changes

- Move the SDK to the v2 page-memory API as the only parse/API flow. Parse, job,
  document, and retrieval requests now always use `/v2`; the public v1 API
  version switching surface is removed. The SDK adds page chunks, content
  sources, retrieval `chunkTypes`, and page chunk metadata while retaining
  legacy parsed-result chunk inspection for existing v1 result ZIPs.

## 0.10.0

### Minor Changes

- [#106](https://github.com/Ontos-AI/knowhere-node-sdk/pull/106) [`85bdcc2`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/85bdcc277c75d60cd9a470eb67c5927c09b187cf) Thanks [@suguanYang](https://github.com/suguanYang)! - Add document list pagination parameters and response typing, plus document chunk media asset URL fields.

## 0.9.0

### Minor Changes

- [#101](https://github.com/Ontos-AI/knowhere-node-sdk/pull/101) [`ae30b28`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/ae30b28036b31e1c9f3c1a22b49f282d73e7d2a3) Thanks [@suguanYang](https://github.com/suguanYang)! - Add remote document and completed job references to local read helpers. Published document IDs now resolve the current published job ID and cache the parser result ZIP before outline/read/grep operations, and the MCP read tools accept document IDs and job IDs directly while no longer exposing the redundant manual cache-job tool.

## 0.8.0

### Minor Changes

- [#99](https://github.com/Ontos-AI/knowhere-node-sdk/pull/99) [`1abc74b`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/1abc74b4b35f38ba1748781da78e9b5e07552c45) Thanks [@suguanYang](https://github.com/suguanYang)! - Add `documentMetadata` parse/job creation support and preserve planned `documentId` on job creation responses.

## 0.7.0

### Minor Changes

- [#93](https://github.com/Ontos-AI/knowhere-node-sdk/pull/93) [`f238240`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/f2382405df0d9222772e1c70d5dd93bce1dbaa75) Thanks [@suguanYang](https://github.com/suguanYang)! - Add SDK-owned local knowledge tools for parse-result caching, outline, read,
  grep, and search, plus a separate MCP wrapper package that exposes those SDK
  tools over stdio. Add dashboard-login support for the stdio MCP package and a
  dynamic bearer-token provider for short-lived SDK authentication flows.

### Patch Changes

- [#95](https://github.com/Ontos-AI/knowhere-node-sdk/pull/95) [`ce518a5`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/ce518a5c90e85d2c0ca3c2c6bd27309f648e8826) Thanks [@suguanYang](https://github.com/suguanYang)! - Include the repository root in the pnpm workspace (`pnpm-workspace.yaml`) so
  Changesets can resolve the root `@ontos-ai/knowhere-sdk` package during the
  release flow. Previously `changeset version` failed with "Found changeset for
  package @ontos-ai/knowhere-sdk which is not in the workspace", blocking the
  release PR and publish.

## 0.6.0

### Minor Changes

- [#84](https://github.com/Ontos-AI/knowhere-node-sdk/pull/84) [`448e026`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/448e026090c42a12741cdf0f656deb5ec49fe419) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Add agentic context fields (evidenceText, stopReason, failureReason) to RetrievalQueryResponse

### Patch Changes

- [#90](https://github.com/Ontos-AI/knowhere-node-sdk/pull/90) [`1d62d1c`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/1d62d1c31fbb32b265fc5694a43b16ab689d61c1) Thanks [@EricNGOntos](https://github.com/EricNGOntos)! - Make `RetrievalResult.score` nullable (`number | null`) to align with the updated API contract.

  The agentic retrieval route now returns `null` for `score` on chunks found
  only through KG navigation (no BM25 discovery score available). Consumers
  should treat `null` as "no score available" rather than assuming high relevance.

## 0.5.1

### Patch Changes

- [#85](https://github.com/Ontos-AI/knowhere-node-sdk/pull/85) [`25b8c30`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/25b8c303c0e0fb19965c45c0ca83651eb46d7e3c) Thanks [@suguanYang](https://github.com/suguanYang)! - Sync retrieval response types with the current API contract, including evidence text, stop/failure reasons, and typed referenced chunks.

## 0.5.0

### Minor Changes

- [#82](https://github.com/Ontos-AI/knowhere-node-sdk/pull/82) [`c454a57`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/c454a57e50a15e6b48de8d7ad4d4dc10909d7cdc) Thanks [@suguanYang](https://github.com/suguanYang)! - Sync SDK with current worker ZIP contract and agentic retrieval API:
  - Add `DocNav` types for `doc_nav.json` with section tree and resource summaries
  - Expose `HIERARCHY` field on manifest from current worker output
  - Add `documentTopSummary` to all chunk types
  - Mark legacy fields (`tableType`, `chunksSlim`, `hierarchy`) as deprecated
  - Add `useAgentic` parameter to retrieval query
  - Add `answerText` and `referencedChunks` to retrieval response

## 0.4.0

### Minor Changes

- [#69](https://github.com/Ontos-AI/knowhere-node-sdk/pull/69) [`ff5810e`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/ff5810e2b586e1e699618819870703b8528f025f) Thanks [@suguanYang](https://github.com/suguanYang)! - Add document chunk list and get helpers for current document revisions.

## 0.3.1

### Patch Changes

- [#66](https://github.com/Ontos-AI/knowhere-node-sdk/pull/66) [`9dc15d3`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/9dc15d349e70c6a560c07004d14f11492e8ded87) Thanks [@suguanYang](https://github.com/suguanYang)! - Harden the public open-source surface for the Node SDK by adding community
  files and templates, cleaning the README wording, and updating the runtime
  Axios dependency to a non-vulnerable range.

- [#47](https://github.com/Ontos-AI/knowhere-node-sdk/pull/47) [`1171b1a`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/1171b1af9e74f85d481a0dab3b91a3daba53fed9) Thanks [@dependabot](https://github.com/apps/dependabot)! - Refresh the ESLint 10 toolchain and add the explicit flat-config dependency
  needed by the new lint setup.

- [#68](https://github.com/Ontos-AI/knowhere-node-sdk/pull/68) [`c0e047c`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/c0e047cb73866a12b26ba8623ce2b1736f747193) Thanks [@suguanYang](https://github.com/suguanYang)! - Refresh the TypeScript ESLint toolchain and update tests to satisfy the
  stricter lint rules introduced by the newer release.

## 0.3.0

### Minor Changes

- [#63](https://github.com/Ontos-AI/knowhere-node-sdk/pull/63) [`a4120b0`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/a4120b0f356ab35f46333a74c27464e359e7314c) Thanks [@suguanYang](https://github.com/suguanYang)! - Add retrieval query and canonical document lifecycle resources, including the new retrieval response contract with `result.source.*`.

## 0.2.1

### Patch Changes

- [#53](https://github.com/Ontos-AI/knowhere-node-sdk/pull/53) [`765204b`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/765204b5354cd2cdc052e532113751dbf242d324) Thanks [@suguanYang](https://github.com/suguanYang)! - Update `TextChunk.tokens` to match the current API payload shape of `string[]`, and normalize legacy numeric token values out of parsed results so the runtime contract matches the published TypeScript types.

## 0.2.0

### Minor Changes

- [#44](https://github.com/Ontos-AI/knowhere-node-sdk/pull/44) [`74f9a79`](https://github.com/Ontos-AI/knowhere-node-sdk/commit/74f9a794f0cdc11fa286d711710cbf9296497304) Thanks [@suguanYang](https://github.com/suguanYang)! - Rename the published SDK package to `@ontos-ai/knowhere-sdk` and move releases to a Changesets-managed release PR workflow with manual beta snapshot publishes.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-02-12

### Fixed

- Corrected documentation links from `https://knowhereto.ai/docs` to `https://docs.knowhereto.ai`
- Removed references to non-existent files:
  - API.md (API reference)
  - examples/progress.ts (progress tracking example)
  - CONTRIBUTING.md (contributing guide)

## [0.1.0] - 2026-02-12

### Added

- Initial release
- Core SDK functionality for Knowhere document parsing API
- Jobs resource API with full CRUD operations
- High-level `parse()` method for simplified document parsing
- Stream-based file uploads with multipart/form-data support
- Automatic retries with exponential backoff (configurable)
- Adaptive polling for job status with configurable intervals
- Advanced parsing parameters (page ranges, OCR settings, document intelligence)
- Complete TypeScript type definitions with full IntelliSense support
- Comprehensive error handling hierarchy:
  - `KnowhereError` - Base error class
  - `APIError` - HTTP and API errors
  - `ValidationError` - Input validation errors
  - `NetworkError` - Network connectivity errors
  - `JobError` - Job-specific errors
  - `ParseError` - Result parsing errors
- Result parsing from ZIP archives with automatic extraction
- Comprehensive test coverage (199 tests, 90.66% coverage)
- Full support for CommonJS and ES Modules

### Changed

- Updated Node.js requirement to >=20.19.0 (for Vitest 4 compatibility)
- Migrated from ESLint 8 to ESLint 9 with flat config format
- Upgraded TypeScript ESLint from v7 to v8
- Upgraded Vitest to v4.0.18
- Upgraded @types/node to v25.2.3

### Infrastructure

- Added package-lock.json to git for CI dependency caching
- Configured comprehensive pre-publish checks (lint, typecheck, test, build)
- Set up dual-format builds (CJS + ESM) with TypeScript declarations
- Configured ESLint with strict TypeScript rules
- Set up Prettier for consistent code formatting
- Configured Vitest with v8 coverage reporting
