import type { CheckResult, VerifyResult } from "./types.js";

export type GateAction = "ship" | "retry" | "fail";

export interface GateDecision {
  action: GateAction;
  reason: string;
  failedChecks: CheckResult[];
}

/** Gate rule: ship on all-green, otherwise one retry in the same session, then fail. */
export function decideGate(input: { verify: VerifyResult; retryCount: number }): GateDecision {
  if (input.verify.passed) {
    return { action: "ship", reason: "all checks passed", failedChecks: [] };
  }
  const failedChecks = input.verify.checks.filter((check) => !check.passed);
  const names = failedChecks.map((check) => check.name).join(", ") || "verification";
  if (input.retryCount === 0) {
    return { action: "retry", reason: `retrying after failed checks: ${names}`, failedChecks };
  }
  return { action: "fail", reason: `failed after retry: ${names}`, failedChecks };
}
