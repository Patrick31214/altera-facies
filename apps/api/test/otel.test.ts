import { afterEach, describe, expect, it } from 'vitest';
import { startTelemetry } from '../src/otel';

/** Tracing loads only when an OTLP endpoint is configured, with the HTTP, PostgreSQL and ioredis instrumentations. */
describe('telemetry', () => {
  afterEach(() => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  });

  it('stays off without an endpoint', async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    expect(await startTelemetry('af-api-test')).toBeNull();
  });

  it('starts and shuts down with an endpoint', async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:9/';
    const stop = await startTelemetry('af-api-test');
    expect(stop).toBeTypeOf('function');
    await stop!();
  });
});
