export const OPEN_KRITT_PROTOCOL_COMPATIBILITY = {
  version: "open-kritt-v1.2.0",
  source: {
    repository: "https://github.com/Kritt-ai/open-kritt",
    revision: "dabd3d5f82e759bf783955ecc245fea3a984cd38",
  },
  license: "AGPL-3.0",
  /**
   * Requests and answers were recorded from a running Open Kritt at this revision, without a model
   * and without its engine. See `docs/legal-review/open-kritt.md` for what was not seen.
   */
  verification: "partially-live-verified",
  /** Open Kritt gave our request id back in the created scan and in the list of scans. */
  markerRoundTripVerified: true,
  /** The recorded finding was put in by hand. A finding that a model wrote was never seen. */
  modelBackedScanVerified: false,
  /** `GET /api/health` reports this exact `service` value in v1.2.0. */
  serviceIdentity: "open-kritt-backend",
  endpoints: {
    health: { method: "GET", path: "/api/health" },
    workflows: { method: "GET", path: "/api/workflows" },
    postScripts: { method: "GET", path: "/api/post-scripts" },
    agentSkills: { method: "GET", path: "/api/agent-skills" },
    severityRankers: { method: "GET", path: "/api/severity-rankers" },
    modelProviders: { method: "GET", path: "/api/model-providers" },
    modelCatalog: { method: "GET", path: "/api/model-catalog" },
    scansCreate: { method: "POST", path: "/api/scans" },
    scansList: { method: "GET", path: "/api/scans" },
    scanDetail: { method: "GET", path: "/api/scans/:id" },
    findingsList: { method: "GET", path: "/api/scans/:id/vulnerabilities" },
    findingDetail: { method: "GET", path: "/api/vulnerabilities/:id" },
    scanMutation: { method: "PATCH", path: "/api/scans/:id" },
  },
  statuses: {
    scan: [
      "pending",
      "prewarming_cache",
      "queued",
      "running",
      "post_processing",
      "paused",
      "rate_limited",
      "completed",
      "stopped",
      "failed",
    ],
    triage: ["interesting", "uninteresting", "untriaged"],
  },
  limits: {
    serverUrlChars: 4_096,
    requestBodyBytes: 262_144,
    responseBodyBytes: 1_048_576,
    collectionItems: 200,
    catalogItems: 100,
    findingsItems: 1_000,
    fieldChars: 16_000,
    pathChars: 4_096,
    recentDiagnosticEvents: 50,
    scanListPages: 8,
    scanPageSize: 100,
    pollConcurrency: 4,
  },
} as const;
