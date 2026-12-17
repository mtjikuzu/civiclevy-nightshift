import { describe, expect, it } from "vitest";
import { createRedactor } from "../src/redact.js";

describe("redaction", () => {
  it("redacts common key shapes and labelled secrets", () => {
    const redactor = createRedactor();
    const samples = [
      "key sk-abcdefghijklmnop",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_abcdefghijklmnopqrstuvwxyz0123456789",
      "AKIAABCDEFGHIJKLMNOP",
      "xoxb-1234567890-abcdef",
      "Authorization: Bearer abcdefgh1234",
      "api_key=supersecretvalue",
      'token: "anothersecretvalue"',
      "password=mysecretpass"
    ];
    for (const sample of samples) {
      const output = redactor.redactString(sample);
      expect(output).toContain("[REDACTED]");
      expect(output).not.toMatch(/sk-abcdef|ghp_abcd|github_pat|AKIAABCDEF|1234567890|abcdefgh1234|supersecret|anothersecret|mysecretpass/);
    }
    expect(redactor.redactString("api_key=supersecretvalue")).toBe("api_key=[REDACTED]");
    expect(redactor.redactString("plain text stays")).toBe("plain text stays");
  });

  it("redacts known secret values and ignores short or missing ones", () => {
    const redactor = createRedactor({ knownSecrets: ["verysecretvalue", "short", undefined] });
    expect(redactor.redactString("value is verysecretvalue here")).toBe("value is [REDACTED] here");
    expect(redactor.redactString("short stays")).toBe("short stays");
  });

  it("redacts nested objects and arrays without mutating the input", () => {
    const redactor = createRedactor({ knownSecrets: ["topsecret"] });
    const input = {
      a: "sk-1234567890abcdef",
      b: [1, "topsecret", { c: "Bearer abcdefgh" }],
      d: null,
      e: true
    };
    const output = redactor.redactValue(input);
    expect(output).toEqual({
      a: "[REDACTED]",
      b: [1, "[REDACTED]", { c: "Bearer [REDACTED]" }],
      d: null,
      e: true
    });
    expect(input.a).toBe("sk-1234567890abcdef");
  });
});
