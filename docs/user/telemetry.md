# Privacy and telemetry

Not Codex sends no usage data. Telemetry is **Off** by default, and this build has no telemetry address or key of its own. A level other than Off has an effect only on a server that you start with `NOT_CODEX_TELEMETRY_HOST` set to your own receiver.

In **Settings → General → Privacy & telemetry** on web or desktop choose a level. Usage events exclude prompts, replies, file contents and repository names.

- **Minimal** sends individual events with device and app details, provider, catalog model, permissions, tool names, outcomes, timings and token counts. Vendor lists can include early-access models. Custom names become labels. Connection diagnostics are on.
- **Full** adds filtered custom model names, sign-in type, enabled providers, changed setting names, tool counts, performance and automatic error reports. **Assume a custom name can identify your company or deployment.**
- **Off** (default) stops usage events, automatic error reports, connection diagnostics and agent feedback delivery. Queued events are dropped. In-flight requests can finish. Provider requests, update checks, mobile reports, local logs and your own exports have separate controls.

## Check other devices

Settings lists computers that differ from this device. Changes apply to connected, writable, unlocked hosts. Check which hosts accepted the change. Applying Full can immediately raise connected hosts on Minimal. Raising a host from Off needs confirmation. Reconnecting can lower a host's level if your choice is newer, never raise it.

Check offline or read-only hosts directly. Hosts that predate the three levels ignore your saved choice. To opt out, set `NOT_CODEX_TELEMETRY_ENABLED=false` on those hosts.

## Environment variables and managed policies

Set `NOT_CODEX_TELEMETRY_ENABLED=false` before starting a server. For a service put it in [`service.env`](./background-service.md#configure-the-service-environment) and run `notcodex service restart`. For desktop set it in your login shell or PowerShell profile and restart. For WSL set it in Windows user environment variables. Check that Settings shows a locked level.

Precedence, highest first:

1. [Managed policy](./managed-policy.md#other-capabilities) disabling telemetry
2. `DO_NOT_TRACK=1`
3. `NOT_CODEX_TELEMETRY_ENABLED=false`
4. `NOT_CODEX_TELEMETRY_TIER` (`off`, `minimal` or `full`, invalid values mean Off)
5. `NOT_CODEX_TELEMETRY_ENABLED=true` (can override saved Off)
6. CI detection (Off), then saved choice

## Separate diagnostics

- On mobile disable **Send crash reports** and **Send connection traces** in **Settings → About Not Codex → Diagnostics**. Host settings don't control these. Crash reports can include messages, stack traces and IDs. Review local reports before sharing.
- At Minimal and Full, Connect traces include timings, request paths, thread and environment IDs, session ID, version and error types. A relay that you run can forward traces and mobile reports to Axiom.
- **Settings → Sharing & access → Publish agent activity** shares project and thread titles, models and status with the relay for [phone alerts](./remote-access.md#mobile-notifications). Turn it off separately on each host.

## Your data

Hashed IDs link installations, devices and Connect accounts over time. Events go to the receiver that you set, so you decide how long they stay there. Turning telemetry off leaves data that was already sent in place.

## Agent feedback

Agent feedback is **Off** by default. The setting shows only on a server that you start with `NOT_CODEX_TELEMETRY_HOST`. There, in **Settings → Maintenance → Agent feedback**, choose **Off** (default), **When I ask** or **Automatic**. Review redactions before approving. **Include the conversation** adds up to 16 KB of text. Automatic reports omit conversation and free-form text but can include tool names, error codes, provider and model. Reports stay local when telemetry is Off. Inspect them with `notcodex feedback list`.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from Not Codex telemetry, and Off does not stop it.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`NOT_CODEX_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `NOT_CODEX_OTLP_HEADERS` / `NOT_CODEX_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `NOT_CODEX_OTLP_*_URL` plus `NOT_CODEX_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
