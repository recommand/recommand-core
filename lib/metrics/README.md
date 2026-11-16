# Prometheus metrics

The Prometheus registry and the `/metrics` endpoint every package's metrics are
served from.

- `registry.ts` — minimal, dependency free counter/gauge/histogram primitives
and Prometheus text exposition.
- `server.ts` — the `/metrics` endpoint, served on its own port.

## Wiring

A package registers its metrics with `registry.register(...)`, importing
`Counter`, `Gauge`, `Histogram` and `registry` from `@core/lib/metrics`.

`initializeMetricsServer(logger)` is called once from the core package `start`.

## Configuration


| Variable           | Default   | Description                                                                              |
| ------------------ | --------- | ---------------------------------------------------------------------------------------- |
| `METRICS_TOKEN`    | —         | Bearer token required to scrape. **Empty disables the metrics server entirely.**         |
| `METRICS_PORT`     | `9464`    | Port the metrics server listens on.                                                      |
| `METRICS_HOSTNAME` | `0.0.0.0` | Bind address. Keep the default under Docker; the published port is what gets restricted. |



## Deployment

The app container must **never** publish a host port. Kamal boots the new
container and only stops the old one after the proxy has cut over
(`Kamal::Cli::App::Boot#run`), so the two overlap and a fixed published port
fails with `port is already allocated` on every deploy.

Instead the app container gets a stable DNS name on the `kamal` network
(`options: network-alias: peppol-metrics`), and a `metrics-proxy` accessory
publishes host port 9464 and forwards to it. Accessories are not recreated by
`kamal deploy`, so the accessory keeps the port across deploys, and socat
re-resolves the alias per connection so it follows the new container by itself.

Boot it once per destination (it is not part of `kamal deploy`):

```bash
kamal accessory boot metrics-proxy
kamal accessory boot metrics-proxy -d production-ha
```

Restrict the port to the Prometheus node in the host firewall.

The bearer token is the second line of defence, checked in constant time by the
app. socat is a plain TCP forwarder and never sees the token.

During the few seconds of a deploy both app containers answer to the alias, so a
scrape may land on the outgoing one. Counters reset on deploy regardless, and
`rate()` handles resets, so this is harmless.

## Prometheus scrape config

```yaml
scrape_configs:
  - job_name: recommand-peppol
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets:
          - rcmd-prod-hz-01:9464
          - rcmd-prod-do-01:9464
```

Each app server keeps its own in-process counters, so aggregate across
instances in Grafana.

Counters reset to zero on every deploy (they live in process memory); `rate()`
and `increase()` handle that correctly.
