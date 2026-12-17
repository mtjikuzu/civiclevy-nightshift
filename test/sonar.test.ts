import { describe, expect, it } from "vitest";
import {
  createFetchJson,
  createSonarService,
  openIssuesUrl,
  parseOpenIssues,
  parseQualityGateDetails,
  parseQualityGateStatus,
  pullRequestIssuesUrl,
  qualityGateUrl
} from "../src/sonar.js";

describe("sonar client", () => {
  it("builds the documented SonarQube Cloud URLs", () => {
    expect(qualityGateUrl(12)).toBe(
      "https://sonarcloud.io/api/qualitygates/project_status?projectKey=mtjikuzu_civiclevy&pullRequest=12"
    );
    expect(openIssuesUrl()).toBe(
      "https://sonarcloud.io/api/issues/search?componentKeys=mtjikuzu_civiclevy&resolved=false"
    );
    expect(pullRequestIssuesUrl(12)).toBe(
      "https://sonarcloud.io/api/issues/search?componentKeys=mtjikuzu_civiclevy&resolved=false&pullRequest=12"
    );
  });

  it("parses quality gate conditions defensively", () => {
    expect(parseQualityGateDetails(null)).toEqual({ status: null, conditions: [] });
    expect(parseQualityGateDetails({ projectStatus: "weird" })).toEqual({ status: null, conditions: [] });
    expect(parseQualityGateDetails({ projectStatus: { restrictions: [] } })).toEqual({ status: null, conditions: [] });
    expect(
      parseQualityGateDetails({
        projectStatus: {
          status: "ERROR",
          conditions: [
            null,
            {
              metricKey: "new_coverage",
              status: "ERROR",
              actualValue: 70,
              comparator: "LT",
              errorThreshold: "80"
            },
            { metricKey: "bugs", status: "OK" }
          ]
        }
      })
    ).toEqual({
      status: "ERROR",
      conditions: [
        {
          metricKey: "new_coverage",
          status: "ERROR",
          actualValue: "70",
          comparator: "LT",
          errorThreshold: "80"
        },
        {
          metricKey: "bugs",
          status: "OK",
          actualValue: null,
          comparator: null,
          errorThreshold: null
        }
      ]
    });
    expect(parseQualityGateDetails({ projectStatus: { conditions: [{}] } })).toEqual({
      status: null,
      conditions: [{ metricKey: "", status: "UNKNOWN", actualValue: null, comparator: null, errorThreshold: null }]
    });
  });

  it("parses quality gate and issues payloads defensively", () => {
    expect(parseQualityGateStatus({ projectStatus: { status: "OK" } })).toBe("OK");
    expect(parseQualityGateStatus({ projectStatus: {} })).toBeNull();
    expect(parseQualityGateStatus(null)).toBeNull();
    expect(parseQualityGateStatus({ projectStatus: "weird" })).toBeNull();

    const issues = Array.from({ length: 25 }, (_, index) => ({
      key: `k${index}`,
      message: `m${index}`,
      severity: "MAJOR"
    }));
    const parsed = parseOpenIssues({ total: 30, issues: [null, ...issues] });
    expect(parsed.count).toBe(30);
    expect(parsed.issues).toHaveLength(20);
    expect(parsed.issues[0]).toEqual({ key: "k0", message: "m0", severity: "MAJOR" });
    expect(parseOpenIssues({ issues: [{ key: 1 }] }).issues[0]).toEqual({
      key: "",
      message: "",
      severity: "UNKNOWN"
    });
    expect(parseOpenIssues({})).toEqual({ count: 0, issues: [] });
  });

  it("wraps fetch into a JSON getter that throws on non-ok responses", async () => {
    const seen: { url: string; init: unknown }[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      if (String(url).includes("bad")) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ hello: "world" }) } as Response;
    }) as typeof fetch;
    const fetchJson = createFetchJson(fetchImpl);
    expect(await fetchJson("https://example.test/good")).toEqual({ hello: "world" });
    expect(seen[0]?.init).toEqual({ headers: { Accept: "application/json" } });
    await expect(fetchJson("https://example.test/bad")).rejects.toThrow("status 500");
  });

  it("returns quality gate status and open issues, tolerating failures", async () => {
    const service = createSonarService({
      fetchJson: async (url) => {
        if (url.includes("qualitygates")) return { projectStatus: { status: "ERROR" } };
        return { total: 1, issues: [{ key: "a", message: "bug", severity: "CRITICAL" }] };
      }
    });
    expect(await service.qualityGate(4)).toBe("ERROR");
    expect(await service.openIssues()).toEqual({
      available: true,
      count: 1,
      issues: [{ key: "a", message: "bug", severity: "CRITICAL" }]
    });

    const failing = createSonarService({
      fetchJson: async () => {
        throw new Error("network blocked");
      }
    });
    expect(await failing.qualityGate(4)).toBeNull();
    expect(await failing.openIssues()).toEqual({
      available: false,
      count: 0,
      issues: [],
      error: "network blocked"
    });

    const stringError = createSonarService({
      fetchJson: async () => {
        throw "plain failure";
      }
    });
    expect((await stringError.openIssues()).error).toBe("plain failure");
  });

  it("fetches quality gate details and pull request issues", async () => {
    const urls: string[] = [];
    const service = createSonarService({
      fetchJson: async (url) => {
        urls.push(url);
        if (url.includes("qualitygates")) {
          return {
            projectStatus: {
              status: "ERROR",
              conditions: [{ metricKey: "duplications", status: "ERROR", actualValue: "5", errorThreshold: "3" }]
            }
          };
        }
        return { total: 1, issues: [{ key: "pr1", message: "PR bug", severity: "MAJOR" }] };
      }
    });
    expect(await service.qualityGateDetails!(9)).toEqual({
      status: "ERROR",
      conditions: [
        {
          metricKey: "duplications",
          status: "ERROR",
          actualValue: "5",
          comparator: null,
          errorThreshold: "3"
        }
      ]
    });
    expect(await service.pullRequestIssues!(9)).toEqual({
      available: true,
      count: 1,
      issues: [{ key: "pr1", message: "PR bug", severity: "MAJOR" }]
    });
    expect(urls).toEqual([qualityGateUrl(9), pullRequestIssuesUrl(9)]);

    const failing = createSonarService({
      fetchJson: async () => {
        throw new Error("offline");
      }
    });
    expect(await failing.qualityGateDetails!(9)).toEqual({ status: null, conditions: [] });
  });

  it("uses the default fetch implementation when none is injected", async () => {
    const service = createSonarService({ fetchJson: async () => ({ projectStatus: { status: "OK" } }) });
    expect(await service.qualityGate(1)).toBe("OK");
  });
});
