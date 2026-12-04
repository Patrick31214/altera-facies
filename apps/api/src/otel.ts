/**
 * OpenTelemetry tracing hooks. Enabled when OTEL_EXPORTER_OTLP_ENDPOINT is set: HTTP (every API
 * request and outbound call), PostgreSQL and ioredis spans are exported over OTLP/HTTP. Only these
 * three instrumentations are loaded (not the auto-instrumentation bundle, whose cloud resource
 * detectors pull in dependencies we do not use). Must load before other modules.
 */
export async function startTelemetry(serviceName: string): Promise<(() => Promise<void>) | null> {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return null;
  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http');
  const { PgInstrumentation } = await import('@opentelemetry/instrumentation-pg');
  const { IORedisInstrumentation } = await import('@opentelemetry/instrumentation-ioredis');
  const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http');
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }),
    instrumentations: [new HttpInstrumentation(), new PgInstrumentation(), new IORedisInstrumentation()],
  });
  sdk.start();
  return () => sdk.shutdown();
}
