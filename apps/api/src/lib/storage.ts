import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Config } from "../config.js";

/** Object storage for uploads and converted scans. A test seam: the integration tests use an in-memory store. */
export interface Storage {
  /** A URL the browser can PUT the file to, valid for the configured time. */
  uploadUrl(key: string): Promise<string>;
  /** A URL the browser can GET the object from, valid for the configured time. */
  downloadUrl(key: string): Promise<string>;
  /** The object's size, or undefined when there is none. */
  size(key: string): Promise<number | undefined>;
  /** The whole object; fails if it is larger than maxBytes. */
  read(key: string, maxBytes: number): Promise<Buffer>;
  write(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Deletes every object under the prefix. Deleting what is not there is not an error. */
  removePrefix(prefix: string): Promise<void>;
  ping(): Promise<void>;
}

export class TooLarge extends Error {}

export class S3Storage implements Storage {
  private readonly s3: S3Client;
  // Signed URLs carry the host they were signed for, so the browser-facing endpoint needs its own client.
  private readonly signer: S3Client;

  constructor(
    private readonly c: Pick<
      Config,
      | "S3_BUCKET"
      | "S3_REGION"
      | "S3_ENDPOINT"
      | "S3_PUBLIC_ENDPOINT"
      | "S3_FORCE_PATH_STYLE"
      | "S3_ACCESS_KEY_ID"
      | "S3_SECRET_ACCESS_KEY"
      | "S3_TIMEOUT_MS"
      | "SIGNED_URL_TTL_SECONDS"
    >,
  ) {
    const base: S3ClientConfig = {
      region: c.S3_REGION,
      forcePathStyle: c.S3_FORCE_PATH_STYLE,
      maxAttempts: 3,
      // Otherwise a signed PUT carries the checksum of an empty body, and the store refuses the real file.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: { requestTimeout: c.S3_TIMEOUT_MS, connectionTimeout: 5_000 },
      ...(c.S3_ACCESS_KEY_ID && c.S3_SECRET_ACCESS_KEY
        ? { credentials: { accessKeyId: c.S3_ACCESS_KEY_ID, secretAccessKey: c.S3_SECRET_ACCESS_KEY } }
        : {}),
    };
    this.s3 = new S3Client({ ...base, ...(c.S3_ENDPOINT ? { endpoint: c.S3_ENDPOINT } : {}) });
    const pub = c.S3_PUBLIC_ENDPOINT ?? c.S3_ENDPOINT;
    this.signer = pub === c.S3_ENDPOINT ? this.s3 : new S3Client({ ...base, ...(pub ? { endpoint: pub } : {}) });
  }

  uploadUrl(key: string) {
    return getSignedUrl(this.signer, new PutObjectCommand({ Bucket: this.c.S3_BUCKET, Key: key }), {
      expiresIn: this.c.SIGNED_URL_TTL_SECONDS,
    });
  }

  downloadUrl(key: string) {
    return getSignedUrl(this.signer, new GetObjectCommand({ Bucket: this.c.S3_BUCKET, Key: key }), {
      expiresIn: this.c.SIGNED_URL_TTL_SECONDS,
    });
  }

  async size(key: string) {
    try {
      const head = await this.s3.send(new HeadObjectCommand({ Bucket: this.c.S3_BUCKET, Key: key }));
      return head.ContentLength ?? 0;
    } catch (err) {
      if (err instanceof NotFound) return undefined;
      throw err;
    }
  }

  async read(key: string, maxBytes: number) {
    const out = await this.s3.send(new GetObjectCommand({ Bucket: this.c.S3_BUCKET, Key: key }));
    if ((out.ContentLength ?? 0) > maxBytes) throw new TooLarge(`object is ${out.ContentLength} bytes; the limit is ${maxBytes}`);
    if (!out.Body) throw new Error("object has no body");
    return Buffer.from(await out.Body.transformToByteArray());
  }

  async write(key: string, body: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.c.S3_BUCKET, Key: key, Body: body, ContentType: contentType }));
  }

  async removePrefix(prefix: string) {
    for (let token: string | undefined; ;) {
      const page = await this.s3.send(new ListObjectsV2Command({ Bucket: this.c.S3_BUCKET, Prefix: prefix, ContinuationToken: token }));
      const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
      if (keys.length) await this.s3.send(new DeleteObjectsCommand({ Bucket: this.c.S3_BUCKET, Delete: { Objects: keys, Quiet: true } }));
      token = page.NextContinuationToken;
      if (!token) return;
    }
  }

  async ping() {
    await this.s3.send(new ListObjectsV2Command({ Bucket: this.c.S3_BUCKET, MaxKeys: 1 }));
  }

  /** Creates the bucket if it is missing: for local stacks, where nothing else would. */
  async ensureBucket() {
    try {
      await this.s3.send(new CreateBucketCommand({ Bucket: this.c.S3_BUCKET }));
      return true;
    } catch (err) {
      if (err instanceof BucketAlreadyOwnedByYou || (err instanceof Error && err.name === "BucketAlreadyExists")) return false;
      throw err;
    }
  }
}

/** Wraps a store so every call is timed and its result recorded as the "storage" dependency. */
export function tracked(s: Storage, track: <T>(dependency: string, fn: () => Promise<T>) => Promise<T>): Storage {
  return {
    uploadUrl: (k) => s.uploadUrl(k),
    downloadUrl: (k) => s.downloadUrl(k),
    size: (k) => track("storage", () => s.size(k)),
    read: (k, max) => track("storage", () => s.read(k, max)),
    write: (k, b, t) => track("storage", () => s.write(k, b, t)),
    removePrefix: (p) => track("storage", () => s.removePrefix(p)),
    ping: () => s.ping(),
  };
}
