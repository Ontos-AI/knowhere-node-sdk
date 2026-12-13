import { createHash } from 'node:crypto';

export default function createDownloadIdentity(jobId: string, response: Response): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        jobId,
        response.headers.get('etag'),
        response.headers.get('last-modified'),
        response.headers.get('content-range')?.split('/').at(-1) ??
          response.headers.get('content-length'),
      ]),
    )
    .digest('hex');
}
