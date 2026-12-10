// pi-route settings for Phase 1. Phase 2 moves models and rules into policy.yaml and its loader;
// this file then keeps only what is not policy (plugin version, virtual model id, trace location).

export const PLUGIN_VERSION = "0.1.0";

export interface ModelRef {
  provider: string;
  id: string;
}

// The model pool (tested in Phase 0, docs/platform-notes.md).
export const MODELS: Record<"strong" | "cheap", ModelRef> = {
  strong: { provider: "google", id: "gemini-3.5-flash-lite" }, // configuration A
  cheap: { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" }, // configuration B
};

// The virtual model Pi selects while routing is on. Pi calls its route() before every request.
export const VIRTUAL: ModelRef = { provider: "pi-route", id: "auto" };

// Phase 1 has no routing rules yet: a new session starts on this tier and stays on whatever model answered last.
export const DEFAULT_TIER: "strong" | "cheap" = "cheap";

// `/route off` with no argument pins configuration A's model (the brief: "returns Pi to a single pinned model").
export const DEFAULT_PIN: "strong" | "cheap" = "strong";

export const label = (m: ModelRef | undefined): string => (m ? `${m.provider}/${m.id}` : "none");
