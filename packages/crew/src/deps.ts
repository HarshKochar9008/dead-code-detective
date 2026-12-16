import type { Integrations } from "@dcd/integrations";
import type { ModelProvider, OmegaAgent } from "@future-agi/omega-core";

/** Everything the workflows need from outside. */
export interface Deps extends Integrations {
  agents: { investigator: OmegaAgent; auditor: OmegaAgent };
  /** The model providers that the agents name. */
  providers: readonly ModelProvider[];
}
