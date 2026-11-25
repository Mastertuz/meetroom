'use strict';

const { monitorEventLoopDelay } = require('node:perf_hooks');

// Метрики в текстовом формате Prometheus (exposition format 0.0.4) без внешних зависимостей.

const HTTP_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];
const LOOP_RESOLUTION_MS = 20;
const DB_BUCKETS = [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5];
// Заранее объявленные события: ряд существует со значением 0, поэтому rate() не теряет первое срабатывание
const KNOWN_EVENTS = ['booking.created', 'booking.cancelled', 'booking.conflict', 'series.created', 'user.login', 'user.login_failed',
  'user.locked', 'user.registered', 'session.reuse_detected', 'feedback.created'];

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

class Histogram {
  constructor(buckets) {
    this.buckets = buckets;
    this.series = new Map(); // "метки" -> { counts, sum, count }
  }

  observe(labels, value) {
    let h = this.series.get(labels);
    if (!h) {
      h = { counts: new Array(this.buckets.length).fill(0), sum: 0, count: 0 };
      this.series.set(labels, h);
    }
    this.buckets.forEach((le, i) => { if (value <= le) h.counts[i]++; });
    h.sum += value;
    h.count++;
  }

  render(name, help) {
    const out = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`];
    for (const [labels, h] of this.series) {
      this.buckets.forEach((le, i) => out.push(`${name}_bucket{${labels},le="${le}"} ${h.counts[i]}`));
      out.push(`${name}_bucket{${labels},le="+Inf"} ${h.count}`, `${name}_sum{${labels}} ${h.sum.toFixed(6)}`, `${name}_count{${labels}} ${h.count}`);
    }
    return out;
  }
}

class Metrics {
  constructor({ version = 'dev' } = {}) {
    this.version = version;
    this.requests = new Map();   // "method|route|status" -> n
    this.durations = new Histogram(HTTP_BUCKETS);
    this.queries = new Histogram(DB_BUCKETS);
    this.events = new Map(KNOWN_EVENTS.map((e) => [e, 0]));
    this.slowQueries = 0;
    this.inFlight = 0;
    this.loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    this.loop.enable();
  }

  observe(method, route, status, seconds) {
    const rk = `${method}|${route}|${status}`;
    this.requests.set(rk, (this.requests.get(rk) || 0) + 1);
    this.durations.observe(`method="${method}",route="${esc(route)}"`, seconds);
  }

  /** Время запроса к БД. Метка — только вид операции: текст SQL в метках дал бы неограниченное число рядов. */
  observeQuery(sql, seconds) {
    const op = /^\s*(\w+)/.exec(sql)?.[1]?.toLowerCase() ?? 'other';
    this.queries.observe(`op="${op}"`, seconds);
  }

  countEvent(type) { this.events.set(type, (this.events.get(type) || 0) + 1); }
  requestStarted() { this.inFlight++; }
  requestFinished() { this.inFlight--; }

  /** @param {Record<string, {help: string, value: number, type?: string}>} extra дополнительные показатели (БД, кэш) */
  render(extra = {}) {
    const out = ['# HELP http_requests_total Количество обработанных HTTP-запросов', '# TYPE http_requests_total counter'];
    for (const [k, n] of this.requests) {
      const [method, route, status] = k.split('|');
      out.push(`http_requests_total{method="${method}",route="${esc(route)}",status="${status}"} ${n}`);
    }
    out.push(...this.durations.render('http_request_duration_seconds', 'Время обработки запроса'));
    out.push(...this.queries.render('db_query_duration_seconds', 'Время запросов к БД'));
    out.push('# HELP meetroom_events_total Доменные события', '# TYPE meetroom_events_total counter');
    for (const [type, n] of this.events) out.push(`meetroom_events_total{event="${esc(type)}"} ${n}`);
    out.push('# HELP meetroom_build_info Версия приложения', '# TYPE meetroom_build_info gauge',
      `meetroom_build_info{version="${esc(this.version)}",node="${process.version}"} 1`);

    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    // измеритель включает собственный шаг таймера — вычитаем его, иначе простаивающий сервер показывает 20–30 мс (дефект Д-05)
    const p99 = Math.max(0, this.loop.percentile(99) / 1e9 - LOOP_RESOLUTION_MS / 1000);
    this.loop.reset();
    const base = {
      process_uptime_seconds: { help: 'Время работы процесса', value: process.uptime() },
      process_cpu_seconds_total: { help: 'Процессорное время процесса', value: (cpu.user + cpu.system) / 1e6, type: 'counter' },
      process_resident_memory_bytes: { help: 'RSS процесса', value: mem.rss },
      nodejs_heap_used_bytes: { help: 'Используемая куча V8', value: mem.heapUsed },
      nodejs_eventloop_lag_p99_seconds: { help: 'Задержка цикла событий, p99', value: Number.isFinite(p99) ? p99 : 0 },
      http_requests_in_flight: { help: 'Запросов в обработке', value: this.inFlight },
      db_slow_queries_total: { help: 'Запросов БД дольше порога', value: this.slowQueries, type: 'counter' },
    };
    for (const [name, g] of Object.entries({ ...base, ...extra })) {
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} ${g.type ?? 'gauge'}`, `${name} ${g.value}`);
    }
    return `${out.join('\n')}\n`;
  }
}

module.exports = { Metrics };
