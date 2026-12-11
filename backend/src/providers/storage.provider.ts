import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

/**
 * Object-storage provider (Step 5) — S3-compatible presigned PUT URLs.
 *
 * The interface is what UploadsController uses. The stub keeps the old
 * demo behaviour (a fake URL, clearly labelled). The S3 implementation
 * builds a real AWS Signature Version 4 presigned URL with Node's
 * built-in crypto — no AWS SDK, no network call, no credentials on the
 * phone: the phone PUTs the file straight to storage with the signed URL.
 * Any S3-compatible endpoint works (AWS S3, MinIO, Wasabi, DigitalOcean
 * Spaces, …) — set S3_ENDPOINT to the provider's endpoint.
 */
export interface StorageProvider {
  signUpload(objectKey: string, contentType: string): { objectKey: string; uploadUrl: string; expiresInSeconds: number; provider: string };
}

@Injectable()
export class StubStorageProvider implements StorageProvider {
  signUpload(objectKey: string, _contentType: string): { objectKey: string; uploadUrl: string; expiresInSeconds: number; provider: string } {
    return {
      objectKey,
      uploadUrl: `https://stub-storage.local/${objectKey}?signature=stub&expires=900`,
      expiresInSeconds: 900,
      provider: 'stub',
    };
  }
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

@Injectable()
export class S3StorageProvider implements StorageProvider {
  private log = new Logger('S3StorageProvider');

  constructor(
    private opts: {
      endpoint: string;
      bucket: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
      /** Virtual-hosted style (https://bucket.endpoint/key) vs path style (https://endpoint/bucket/key). Default: path style, which works with MinIO and most S3-compatible stores. */
      pathStyle?: boolean;
      /** Injectable clock for tests (returns a Date). */
      now?: () => Date;
    },
  ) {}

  signUpload(objectKey: string, contentType: string): { objectKey: string; uploadUrl: string; expiresInSeconds: number; provider: string } {
    const expiresInSeconds = 900;
    const now = this.opts.now ? this.opts.now() : new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); // YYYYMMDDTHHMMSSZ
    const dateStamp = amzDate.slice(0, 8);
    const endpoint = this.opts.endpoint.replace(/\/$/, '');
    const host = new URL(endpoint).host;
    const encodedKey = objectKey.split('/').map((s) => encodeURIComponent(s)).join('/');
    const canonicalUri = this.opts.pathStyle === false ? `/${encodedKey}` : `/${this.opts.bucket}/${encodedKey}`;
    const canonicalHost = this.opts.pathStyle === false ? `${this.opts.bucket}.${host}` : host;
    const scope = `${dateStamp}/${this.opts.region}/s3/aws4_request`;
    const params = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.opts.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresInSeconds),
      'X-Amz-SignedHeaders': 'content-type;host',
    });
    const canonicalRequest = [
      'PUT',
      canonicalUri,
      params.toString(),
      `content-type:${contentType}\nhost:${canonicalHost}\n`,
      'content-type;host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex')].join('\n');
    const kDate = hmac(`AWS4${this.opts.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.opts.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = hmac(kSigning, stringToSign).toString('hex');
    params.set('X-Amz-Signature', signature);
    const uploadUrl = `${endpoint}${canonicalUri}?${params.toString()}`;
    this.log.log(`[S3] presigned PUT ${this.opts.bucket}/${objectKey} (expires ${expiresInSeconds}s)`);
    return { objectKey, uploadUrl, expiresInSeconds, provider: 's3' };
  }
}
