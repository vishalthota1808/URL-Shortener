
# URL Shortener - Performance Results

## Baseline (Without Redis)

- Date: 7 December 2026
- Tool: k6
- Virtual users: 10
- Duration: 30 seconds
- Endpoint: GET /TqHYCcr

| Metric | Result |
|---|---:|
| Total requests | 3,396 |
| Throughput | 112.88 req/s |
| Average latency | 88.22 ms |
| Median latency | 66.9 ms |
| p90 latency | 182.62 ms |
| p95 latency | 229.08 ms |
| Maximum latency | 514.6 ms |
| Failed requests | 0% |
| Successful checks | 100% |

Redis: Not implemented (baseline)

## With Redis caching

- Date: 8 December 2026
- Tool: k6
- Virtual users: 10
- Duration: 30 seconds
- Endpoint: GET /Krbv08C
- Caching: `resolveLink` read-through cache (Redis), click recording still in Postgres

| Metric | Baseline | With Redis | Change |
|---|---:|---:|---:|
| Total requests | 3,396 | 4,260 | +25.5% |
| Throughput | 112.88 req/s | 141.66 req/s | +25.5% |
| Average latency | 88.22 ms | 70.28 ms | -20.3% |
| Median latency | 66.9 ms | 52.06 ms | -22.2% |
| p90 latency | 182.62 ms | 143.45 ms | -21.4% |
| p95 latency | 229.08 ms | 188.08 ms | -17.9% |
| Maximum latency | 514.6 ms | 465.97 ms | -9.5% |
| Failed requests | 0% | 0% | — |
| Successful checks | 100% | 100% | — |

Note: the redirect still writes a click to Postgres on every request (single atomic
statement), so remaining latency is DB write-bound. Buffering clicks in Redis is the
next step if more throughput is needed.
