import createDownloadIdentity from './create-download-identity.js';
import type { ArchiveReadParams } from './streamed-parsed-document-sync.js';

export default async function downloadArchiveStream(
  params: ArchiveReadParams,
  identity: string,
  validateResponse?: (response: Response) => Response,
): Promise<ReadableStream<Uint8Array>> {
  const response: Response = await fetch(params.resultUrl, {
    signal: params.signal,
    headers: validateResponse ? { Range: 'bytes=0-' } : undefined,
  });
  try {
    if (!response.ok)
      throw Object.assign(new Error(`Parsed result download failed (HTTP ${response.status}).`), {
        status: response.status,
      });
    const validated: Response = validateResponse ? validateResponse(response) : response;
    if (!validateResponse && createDownloadIdentity(params.jobId, validated) !== identity)
      throw new Error('Parsed result archive identity changed before sequential download.');
    if (!validated.body) throw new Error('Parsed result download returned an empty body.');
    return validated.body;
  } catch (error) {
    await response.body?.cancel().catch((): void => undefined);
    throw error;
  }
}
