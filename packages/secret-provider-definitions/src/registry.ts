import { makeSecretProviderDefinitionRegistry } from "@notcodex/secret-provider-core/shared/definition";
import * as OnePassword from "@notcodex/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
