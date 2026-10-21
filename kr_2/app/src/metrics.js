'use strict';

// Метрики в текстовом формате Prometheus (exposition format 0.0.4) без внешних зависимостей.

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];

class Metrics {
  constructor() {
    this.requests = new Map();   // "method|route|status" -> n
    this.durations = new Map();  // "method|route" -> { buckets: number[], sum, count }
    this.startedAt = Date.now();
  }

  observe(method, route, status, seconds) {
    const rk = `${method}|${route}|${status}`;
    this.requests.set(rk, (this.requests.get(rk) || 0) + 1);
    const dk = `${method}|${route}`;
    let h = this.durations.get(dk);
    if (!h) {
      h = { buckets: new Array(BUCKETS.length).fill(0), sum: 0, count: 0 };
      this.durations.set(dk, h);
    }
    BUCKETS.forEach((le, i) => { if (seconds <= le) h.buckets[i]++; });
    h.sum += seconds;
    h.count++;
  }

  /** @param {Record<string, {help: string, value: number}>} gauges дополнительные показатели (БД, кэш) */
  render(gauges = {}) {
    const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const out = [];
    out.push('# HELP http_requests_total Количество обработанных HTTP-запросов', '# TYPE http_requests_total counter');
    for (const [k, n] of this.requests) {
      const [method, route, status] = k.split('|');
      out.push(`http_requests_total{method="${method}",route="${esc(route)}",status="${status}"} ${n}`);
    }
    out.push('# HELP http_request_duration_seconds Время обработки запроса', '# TYPE http_request_duration_seconds histogram');
    for (const [k, h] of this.durations) {
      const [method, route] = k.split('|');
      const lbl = `method="${method}",route="${esc(route)}"`;
      BUCKETS.forEach((le, i) => out.push(`http_request_duration_seconds_bucket{${lbl},le="${le}"} ${h.buckets[i]}`));
      out.push(`http_request_duration_seconds_bucket{${lbl},le="+Inf"} ${h.count}`);
      out.push(`http_request_duration_seconds_sum{${lbl}} ${h.sum.toFixed(6)}`);
      out.push(`http_request_duration_seconds_count{${lbl}} ${h.count}`);
    }
    const mem = process.memoryUsage();
    const base = {
      process_uptime_seconds: { help: 'Время работы процесса', value: process.uptime() },
      process_resident_memory_bytes: { help: 'RSS процесса', value: mem.rss },
      nodejs_heap_used_bytes: { help: 'Используемая куча V8', value: mem.heapUsed },
    };
    for (const [name, g] of Object.entries({ ...base, ...gauges })) {
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${g.value}`);
    }
    return `${out.join('\n')}\n`;
  }
}

module.exports = { Metrics };
