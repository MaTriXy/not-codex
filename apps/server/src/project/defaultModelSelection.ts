import { DEFAULT_MODEL, ProviderInstanceId, type ModelSelection } from "@notcodex/contracts";

export const getAutoBootstrapDefaultModelSelection = (): ModelSelection => ({
  instanceId: ProviderInstanceId.make("codex"),
  model: DEFAULT_MODEL,
});
