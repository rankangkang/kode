# Product usage data and diagnostics

Telemetry (product usage events, relay connection traces, and mobile diagnostics) is off by default. When explicitly enabled, prompts, responses, file contents, and credentials are never included.

## Product usage events

Product usage events are disabled by default and have no built-in ingest endpoint. To opt in, set `T3CODE_TELEMETRY_ENABLED=true` together with your own `T3CODE_TELEMETRY_HOST` and `T3CODE_TELEMETRY_KEY`. When enabled, the server sends usage events under a hashed random install ID (plus a hashed T3 Connect account ID when signed in, and random client device IDs). Events contain provider, catalog model name (non-catalog models report as custom), reasoning effort, permission mode, turn/request outcome, duration, release channel, and token counts.

## Enable or disable telemetry

- **Server / CLI**: Off by default. Set `T3CODE_TELEMETRY_ENABLED=true` (plus `T3CODE_TELEMETRY_HOST` and `T3CODE_TELEMETRY_KEY` for product usage events) to opt in, or `T3CODE_TELEMETRY_ENABLED=false` / `DO_NOT_TRACK=1` to force off (`DO_NOT_TRACK=1` takes precedence).
- **Desktop app**: Off by default. Export `T3CODE_TELEMETRY_ENABLED=true` (or `false` / `DO_NOT_TRACK=1` to force off) in your shell profile (macOS/Linux) or user environment variables (Windows) and restart.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- **Mobile app**: Both **Send crash reports** and **Send connection traces** are off by default; toggle them separately in **Settings → About T3 Code → Diagnostics**.

## Relay connection diagnostics

Off by default. When opted in with `T3CODE_TELEMETRY_ENABLED=true` (and relay tracing credentials are configured), T3 Connect sends connection timings, request paths, environment/thread IDs, and error types (no addresses, logs, or stack frames). Disabled by `T3CODE_TELEMETRY_ENABLED=false`, `DO_NOT_TRACK=1`, managed policy, or `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED`.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
