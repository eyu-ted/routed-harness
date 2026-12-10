// The one interface every engine implements. Engines give ADVICE; the policy (policy.ts) decides.
import type { Tier } from "../policy-loader.ts";
import type { Features } from "../signals.ts";

export interface Advice {
  tier: Tier;
  confidence: number; // 0..1; 0 = "no opinion" (a failed engine answers 0)
  reason: string;
}

export interface Engine {
  name: string;
  suggest(features: Features, opts: { currentTier: Tier; signal?: AbortSignal }): Promise<Advice>;
}
