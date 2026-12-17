import { describe, expect, it } from "vitest";
import { decideGate } from "../src/gate.js";
import type { VerifyResult } from "../src/types.js";

function verify(checks: { name: string; passed: boolean }[]): VerifyResult {
  return {
    passed: checks.every((check) => check.passed),
    checks: checks.map((check) => ({ ...check, excerpt: check.passed ? "" : `${check.name} broke` })),
    testCount: 3,
    durationMs: 10
  };
}

describe("gate", () => {
  it("ships when every check passed", () => {
    const decision = decideGate({
      verify: verify([
        { name: "gofmt", passed: true },
        { name: "go test", passed: true }
      ]),
      retryCount: 0
    });
    expect(decision).toEqual({ action: "ship", reason: "all checks passed", failedChecks: [] });
  });

  it("retries once with the failed checks", () => {
    const decision = decideGate({
      verify: verify([
        { name: "gofmt", passed: false },
        { name: "coverage", passed: false },
        { name: "go test", passed: true }
      ]),
      retryCount: 0
    });
    expect(decision.action).toBe("retry");
    expect(decision.reason).toContain("gofmt, coverage");
    expect(decision.failedChecks.map((check) => check.name)).toEqual(["gofmt", "coverage"]);
  });

  it("fails after the retry is exhausted", () => {
    const decision = decideGate({
      verify: verify([{ name: "go test", passed: false }]),
      retryCount: 1
    });
    expect(decision.action).toBe("fail");
    expect(decision.reason).toBe("failed after retry: go test");
  });

  it("uses a fallback name when no check is individually listed", () => {
    const decision = decideGate({
      verify: { passed: false, checks: [], testCount: 0, durationMs: 0 },
      retryCount: 0
    });
    expect(decision.reason).toContain("verification");
  });
});
