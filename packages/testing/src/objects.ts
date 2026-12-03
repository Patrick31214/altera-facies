/**
 * Build 2: object storage and malware scanning for integration tests. CI runs MinIO and
 * ClamAV as service containers; locally set TEST_S3_URL / TEST_CLAMAV_URL or run them with
 * Docker (see packages/platform/README.md). Defaults point at those containers on localhost.
 */
export interface TestS3 {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** TEST_S3_URL = http://ACCESS:SECRET@host:port/bucket */
export function testS3(): TestS3 {
  const u = new URL(process.env.TEST_S3_URL ?? 'http://minioadmin:minioadmin@127.0.0.1:9000/af-test');
  return {
    endpoint: `${u.protocol}//${u.host}`,
    bucket: u.pathname.replace(/^\//, '') || 'af-test',
    accessKeyId: decodeURIComponent(u.username),
    secretAccessKey: decodeURIComponent(u.password),
  };
}

/** TEST_CLAMAV_URL = tcp://host:port */
export function testClamavUrl(): string {
  return process.env.TEST_CLAMAV_URL ?? 'tcp://127.0.0.1:3310';
}
