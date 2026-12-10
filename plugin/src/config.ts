// pi-route constants that are NOT policy. Models, tiers and rules live in policy.yaml (see policy-loader.ts).

export const PLUGIN_VERSION = "0.2.0";

export interface ModelRef {
  provider: string;
  id: string;
}

// The virtual model Pi selects while routing is on. Pi calls its route() before every request.
export const VIRTUAL: ModelRef = { provider: "pi-route", id: "auto" };

// `/route off` with no argument pins configuration A's model (the brief: "returns Pi to a single pinned model").
export const DEFAULT_PIN: "strong" | "cheap" = "strong";

export const label = (m: ModelRef | undefined): string => (m ? `${m.provider}/${m.id}` : "none");
