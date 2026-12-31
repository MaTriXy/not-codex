import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";

// Agents inside a managed Not Codex service inherit its home and launcher context; CI has neither.
for (const name of [
  "NOT_CODEX_HOME",
  "NOT_CODEX_CORE_BOOT_SERVICE_UNIT",
  SERVICE_LAUNCHER_CONTEXT_ENV,
]) {
  delete process.env[name];
}
