import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getConfig } from "../config.js";

type S3ErrorLike = {
  name?: string;
  Code?: string;
  $metadata?: { httpStatusCode?: number };
};

function getErrorName(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const e = error as S3ErrorLike;
  return e.name ?? e.Code;
}

function getStatusCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const e = error as S3ErrorLike;
  return e.$metadata?.httpStatusCode;
}

function isNotFoundError(error: unknown): boolean {
  const name = getErrorName(error);
  const status = getStatusCode(error);
  return (
    status === 404 ||
    name === "NotFound" ||
    name === "NoSuchBucket" ||
    name === "NoSuchKey"
  );
}

function isBucketAlreadyExistsError(error: unknown): boolean {
  const name = getErrorName(error);
  return name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists";
}

let cachedClient: S3Client | null = null;

function getS3Client(): S3Client {
  if (cachedClient) return cachedClient;
  const config = getConfig();
  cachedClient = new S3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: config.S3_ACCESS_KEY,
      secretAccessKey: config.S3_SECRET_KEY,
    },
  });
  return cachedClient;
}

async function ensureBucket(bucket: string): Promise<void> {
  const client = getS3Client();
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch (error: unknown) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }

  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error: unknown) {
    if (isBucketAlreadyExistsError(error)) {
      return;
    }
    throw error;
  }
}

export async function ensureBuckets(): Promise<void> {
  const config = getConfig();
  const buckets = [config.S3_BUCKET_MODELS, config.S3_BUCKET_ATTACHMENTS];
  for (const bucket of buckets) {
    await ensureBucket(bucket);
  }
}

export async function uploadBuffer(params: {
  bucket: string;
  key: string;
  body: Buffer | Uint8Array;
  contentType: string;
}): Promise<void> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: params.bucket,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
    })
  );
}

export async function getObjectStreamOrBytes(params: {
  bucket: string;
  key: string;
}): Promise<{ body: Uint8Array; contentType?: string }> {
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({
      Bucket: params.bucket,
      Key: params.key,
    })
  );

  if (!response.Body) {
    throw new Error(`S3 object body is empty: ${params.bucket}/${params.key}`);
  }

  const body = await response.Body.transformToByteArray();
  const contentType = response.ContentType;
  return { body, contentType };
}

export async function deleteObjectSafe(params: {
  bucket: string;
  key: string;
}): Promise<void> {
  const client = getS3Client();
  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: params.bucket,
        Key: params.key,
      })
    );
  } catch (error: unknown) {
    if (isNotFoundError(error)) {
      return;
    }
    // DeleteObject is idempotent on AWS S3; some providers may still throw.
    // The work order asks to ignore errors if it does not exist.
    // For safety, only swallow not-found-like errors.
    throw error;
  }
}
