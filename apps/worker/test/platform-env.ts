import { testClamavUrl, testS3 } from '@af/testing';

/** Build 2: storage and scanner settings for worker tests (MinIO and ClamAV, see @af/testing). */
export function testPlatformEnv(): Record<string, string> {
  const s3 = testS3();
  return {
    S3_ENDPOINT: s3.endpoint,
    S3_BUCKET: s3.bucket,
    S3_ACCESS_KEY: s3.accessKeyId,
    S3_SECRET_KEY: s3.secretAccessKey,
    S3_SSE: 'none',
    CLAMAV_URL: testClamavUrl(),
  };
}
