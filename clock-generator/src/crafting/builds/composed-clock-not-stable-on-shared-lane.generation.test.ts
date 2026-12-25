import { createRequire } from "module";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { oneFoundry } from "../../../tests/configs/foundry-takers";
import { quiet } from "../generate-blueprint-test-helpers";

// Two copies of a foundry and three assemblers on one feed belt, on which Coordinated Sources makes the selected clock
// (metered-takers.generation.test.ts). It judges the clocks it composes with the copies while it chooses. Here every one of those checks says that the copies do not hold, as on a lane where a copy goes
// short; the generation runs the engine from dist/ (vitest.config.ts), so the check is changed on the module the engine calls.
describe("a composed clock that is not stable on a lane the copies share", () => {
    it("is not made: the maker keeps the recommended clock, and the result says so in not_made", async () => {
        const config = await oneFoundry({ copies: 2 });
        const copies = createRequire(__filename)(path.join(__dirname, "..", "..", "..", "dist", "crafting", "shared-lanes", "copies-verdict.js"));
        const verdict = copies.verdictWithCopies;
        let held = 0;
        const spy = vi.spyOn(copies, "verdictWithCopies").mockImplementation((...args: unknown[]) => {
            const judged = verdict(...args);
            if (args[3] !== "Coordinated Sources") return judged;
            if (judged.holds) held++;
            return { ...judged, holds: false };
        });
        try {
            const generated = generateClockAlternatives(config, { logger: quiet });
            // the copies hold under clocks the maker composed: without the change one of them is made
            expect(held).toBeGreaterThan(0);
            expect(generated.alternatives.some(it => it.maker === "per-branch")).toBe(false);
            const composed = generated.not_made.find(it => it.id === "per-branch");
            expect(composed).toMatchObject({ label: "Coordinated Sources" });
            expect(composed!.reason).toMatch(/^the local choice keeps the recommended clock/);
        } finally {
            spy.mockRestore();
        }
    });
});
