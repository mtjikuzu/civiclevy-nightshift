import { SqliteOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { runCrewNight } from "../../src/crew.js";
import { createHarness, r6dItem, r7aItem } from "../crew-harness.js";
import { fail, ok } from "../helpers.js";

const [dir, stop] = process.argv.slice(2);
function kill(): never {
  process.kill(process.pid, "SIGKILL");
  throw new Error("SIGKILL failed");
}

// Kill in the narrow gap after the real SQLite journal commits but before
// control reaches Omega's superstep checkpoint.
if (stop === "after-build") {
  const original = SqliteOmegaDurableTaskJournalStore.prototype.save;
  SqliteOmegaDurableTaskJournalStore.prototype.save = async function (input) {
    const saved = await original.call(this, input);
    if (saved.metadata?.workflowNodeId === "build" && saved.status === "succeeded") kill();
    return saved;
  };
}

const h = await createHarness(dir, {
  clockStart: "2025-05-01T23:58:00",
  items: [r6dItem, r7aItem],
  reportAgentRunner: stop === "summary" ? async () => kill() : undefined,
  tirionImpl: stop === "build" ? kill : undefined,
  extraRunner({ command, args }) {
    if (stop === "catch-up") {
      const open = { headRefName: "crew/r6d", number: 12, state: "OPEN", headRefOid: "one", createdAt: "2025-04-30" };
      if (command === "gh" && args?.includes("all")) return ok(JSON.stringify([
        open, { ...open, headRefName: "crew/r7a", number: 13, headRefOid: "two" },
        { ...open, headRefName: "night/store", number: 14, state: "MERGED", closedAt: "2025-05-01" }
      ]));
      if (args?.includes("rev-parse")) return ok("main");
      if (args?.includes("merge-base")) return fail();
      if (args?.includes("merge")) kill();
    }
    if (stop === "verify" && command === "gofmt") kill();
    if (stop === "ship" && command === "gh" && args?.includes("create")) kill();
    return undefined;
  }
});
await runCrewNight({ ...h.deps, pid: process.pid });
throw new Error("The requested crash point was never reached");
