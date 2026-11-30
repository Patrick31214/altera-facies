import { Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Prometheus metrics (request latency by route), served at /metrics with a bearer token. */
export class Metrics {
  private readonly registry = new Registry();
  private readonly latency: Histogram<'route' | 'method' | 'status'>;

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'af_api_' });
    this.latency = new Histogram({
      name: 'af_api_request_duration_seconds',
      help: 'API request duration by route',
      labelNames: ['route', 'method', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });
  }

  observe(route: string, method: string, status: number, seconds: number): void {
    this.latency.observe({ route, method, status: String(status) }, seconds);
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
