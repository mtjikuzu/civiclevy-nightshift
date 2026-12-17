import { describe, expect, it } from "vitest";
import {
  loadBacklogFiles,
  parseBacklog,
  parseBuildPackItems,
  parseRoadmapItems
} from "../src/backlog.js";
import { readFixture } from "./helpers.js";

describe("backlog parsing", () => {
  it("parses the build pack excerpt into ordered R items and excludes stretch items", async () => {
    const buildPack = await readFixture("build-pack-excerpt.md");
    const items = parseBuildPackItems(buildPack);
    expect(items.map((item) => item.id)).toEqual(["R5b", "R6a", "R6b", "R6c", "R6d", "R7a"]);
    const r6d = items.find((item) => item.id === "R6d");
    expect(r6d).toMatchObject({
      title: "Amend the same profile",
      source: "build-pack",
      estimateMinutes: 35,
      dependencies: ["R6c"]
    });
    expect(r6d?.description).toContain("Use the application workflow");
    expect(r6d?.cases).toHaveLength(2);
    expect(r6d?.cases[0]).toMatch(/^Given an approved address/);
    expect(items.find((item) => item.id === "R6c")?.dependencies).toEqual(["R6b", "R4b"]);
    expect(items.some((item) => item.id.startsWith("S") || item.id.startsWith("V"))).toBe(false);
  });

  it("parses Depends on none as an empty dependency list", () => {
    const markdown = [
      "**R1a · Start the service** | 25 min | Depends on none",
      "",
      "Create a service.",
      "",
      "- Given a clean build, when it starts, then liveness succeeds."
    ].join("\n");
    const items = parseBuildPackItems(markdown);
    expect(items).toHaveLength(1);
    expect(items[0]?.dependencies).toEqual([]);
    expect(items[0]?.cases).toEqual(["Given a clean build, when it starts, then liveness succeeds."]);
  });

  it("parses the roadmap excerpt into E items ordered E0 to E12 with dependencies", async () => {
    const roadmap = await readFixture("roadmap-excerpt.md");
    const items = parseRoadmapItems(roadmap);
    expect(items.map((item) => item.id)).toEqual(["E0", "E1", "E2", "E3", "E12"]);
    const e2 = items.find((item) => item.id === "E2");
    expect(e2).toMatchObject({
      title: "Profile maintenance",
      source: "roadmap",
      estimateMinutes: null,
      dependencies: ["E0", "E1"]
    });
    expect(e2?.cases).toEqual([]);
    const e0 = items.find((item) => item.id === "E0");
    expect(e0?.cases).toHaveLength(2);
    expect(e0?.description).toContain("CEL guard expressions");
    const e1 = items.find((item) => item.id === "E1");
    expect(e1?.dependencies).toEqual(["R14"]);
    const e12 = items.find((item) => item.id === "E12");
    expect(e12?.description).toContain("Full taxpayer taxonomy");
    expect(e12?.cases).toEqual([]);
  });

  it("orders build-pack R items first, then roadmap E items with sequential order values", async () => {
    const buildPack = await readFixture("build-pack-excerpt.md");
    const roadmap = await readFixture("roadmap-excerpt.md");
    const items = parseBacklog(buildPack, roadmap);
    const ids = items.map((item) => item.id);
    expect(ids.slice(0, 6)).toEqual(["R5b", "R6a", "R6b", "R6c", "R6d", "R7a"]);
    expect(ids.slice(6)).toEqual(["E0", "E1", "E2", "E3", "E12"]);
    expect(items.map((item) => item.order)).toEqual(items.map((_, index) => index));
  });

  it("sorts roadmap items numerically even when the file lists them out of order", () => {
    const roadmap = [
      "### E10 · Later | Depends on R14",
      "",
      "Body ten.",
      "",
      "### E2 · Earlier | Depends on E0",
      "",
      "Body two."
    ].join("\n");
    expect(parseRoadmapItems(roadmap).map((item) => item.id)).toEqual(["E2", "E10"]);
  });

  it("loads the primary product specs and falls back to read-only copies", async () => {
    const buildPack = await readFixture("build-pack-excerpt.md");
    const roadmap = await readFixture("roadmap-excerpt.md");
    const seen: string[] = [];
    const items = await loadBacklogFiles({
      productRepo: "/product",
      fallbackDir: "/fallback",
      readFileImpl: async (path) => {
        seen.push(path);
        return path.startsWith("/product/") ? (path.includes("roadmap") ? roadmap : buildPack) : Promise.reject(new Error("missing")).then(() => "");
      }
    });
    expect(seen).toEqual([
      "/product/specs/registry-build-pack.md",
      "/product/specs/roadmap-v1.2.md"
    ]);
    expect(items.length).toBeGreaterThan(5);

    const fallbackSeen: string[] = [];
    const fallbackItems = await loadBacklogFiles({
      productRepo: "/missing-product",
      fallbackDir: "/fallback",
      readFileImpl: async (path) => {
        fallbackSeen.push(path);
        if (path.startsWith("/missing-product/")) throw new Error("missing");
        return path.includes("roadmap") ? roadmap : buildPack;
      }
    });
    expect(fallbackSeen).toEqual([
      "/missing-product/specs/registry-build-pack.md",
      "/fallback/registry-build-pack.md",
      "/missing-product/specs/roadmap-v1.2.md",
      "/fallback/roadmap-v1.2.md"
    ]);
    expect(fallbackItems).toHaveLength(items.length);
  });

  it("throws when neither the product file nor the fallback can be read", async () => {
    await expect(
      loadBacklogFiles({
        productRepo: "/missing",
        fallbackDir: "/also-missing",
        readFileImpl: async () => {
          throw new Error("nope");
        }
      })
    ).rejects.toThrow("nope");
  });
});
