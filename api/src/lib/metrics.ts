type Labels = Record<string, string>;

interface Sample {
  labels: Labels;
  value: number;
}

function labelKey(labels: Labels): string {
  return Object.keys(labels)
    .sort()
    .map((key) => `${key}=${labels[key] ?? ''}`)
    .join(',');
}

function formatLabels(labels: Labels): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) {
    return '';
  }
  const body = entries
    .map(([key, value]) => `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(',');
  return `{${body}}`;
}

abstract class Metric {
  protected readonly samples = new Map<string, Sample>();

  constructor(
    readonly name: string,
    readonly type: 'counter' | 'gauge' | 'histogram',
    readonly help: string,
  ) {}

  protected sample(labels: Labels): Sample {
    const key = labelKey(labels);
    const existing = this.samples.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: Sample = { labels, value: 0 };
    this.samples.set(key, created);
    return created;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} ${this.type}`];
    for (const sample of this.samples.values()) {
      lines.push(`${this.name}${formatLabels(sample.labels)} ${sample.value}`);
    }
    return lines.join('\n');
  }
}

export class Counter extends Metric {
  constructor(name: string, help: string) {
    super(name, 'counter', help);
  }

  inc(labels: Labels = {}, value = 1): void {
    this.sample(labels).value += value;
  }
}

export class Gauge extends Metric {
  constructor(name: string, help: string) {
    super(name, 'gauge', help);
  }

  set(labels: Labels, value: number): void {
    this.sample(labels).value = value;
  }
}

const HISTOGRAM_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

export class Histogram extends Metric {
  private readonly counts = new Map<string, number[]>();
  private readonly totals = new Map<string, { sum: number; count: number }>();

  constructor(name: string, help: string) {
    super(name, 'histogram', help);
  }

  observe(labels: Labels, value: number): void {
    const key = labelKey(labels);
    const counts = this.counts.get(key) ?? new Array<number>(HISTOGRAM_BUCKETS.length).fill(0);
    for (let index = 0; index < HISTOGRAM_BUCKETS.length; index += 1) {
      if (value <= (HISTOGRAM_BUCKETS[index] as number)) {
        counts[index] = (counts[index] ?? 0) + 1;
      }
    }
    this.counts.set(key, counts);
    const total = this.totals.get(key) ?? { sum: 0, count: 0 };
    total.sum += value;
    total.count += 1;
    this.totals.set(key, total);
  }

  override render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [key, counts] of this.counts) {
      const labels = this.samples.get(key)?.labels ?? {};
      for (let index = 0; index < HISTOGRAM_BUCKETS.length; index += 1) {
        lines.push(
          `${this.name}_bucket${formatLabels({ ...labels, le: String(HISTOGRAM_BUCKETS[index]) })} ${counts[index] ?? 0}`,
        );
      }
      const total = this.totals.get(key) ?? { sum: 0, count: 0 };
      lines.push(`${this.name}_bucket${formatLabels({ ...labels, le: '+Inf' })} ${total.count}`);
      lines.push(`${this.name}_sum${formatLabels(labels)} ${total.sum}`);
      lines.push(`${this.name}_count${formatLabels(labels)} ${total.count}`);
    }
    return lines.join('\n');
  }
}

export const metrics = {
  submissions: new Counter(
    'popns_contact_submissions_total',
    'Contact submissions by outcome',
  ),
  spamScore: new Histogram('popns_contact_spam_score', 'Spam score distribution'),
  requestDuration: new Histogram(
    'popns_http_request_duration_seconds',
    'HTTP request duration in seconds',
  ),
  outboxPending: new Gauge('popns_outbox_pending', 'Outbox rows awaiting delivery'),
  outboxSent: new Counter('popns_outbox_sent_total', 'Outbox rows delivered'),
  outboxFailed: new Counter('popns_outbox_failed_total', 'Outbox rows that exhausted retries'),
  rateLimited: new Counter('popns_rate_limited_total', 'Requests rejected by a rate limit'),
  dbReady: new Gauge('popns_db_ready', 'Database readiness (1 ready, 0 not ready)'),
};

export function renderMetrics(): string {
  return Object.values(metrics)
    .map((metric) => metric.render())
    .join('\n\n')
    .concat('\n');
}
