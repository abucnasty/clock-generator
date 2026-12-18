import { createRequire } from "module";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "./generate-blueprint";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import type { Config } from "../config/schema";
import type { MakerLogEvent } from "./maker-log";
import { quiet } from "./generate-blueprint-test-helpers";

// the generation tests run the engine from dist/ (vitest.config.ts): the Find gate's observer is watched on the module the engine calls
const preview = createRequire(__filename)(path.join(__dirname, "..", "..", "dist", "crafting", "find-production-preview.js"));

/** The lines of the Find gate (MAKER-LOG.md): a clock it examined, and the clock that passed */
interface Examined { event: "find_examined"; id: string; qualifies: boolean; windows: string }
interface Confirmed { event: "find_confirmed"; clock: string; windows: string }

// the flying robot frame build (MAKER-LOG.md's example of the line): its clocks pass the Find gate
describe("the clocks the Find gate examined, in the maker log", () => {
    let config: Config;
    const outer = process.env.CLOCK_FIND_PREVIEW;
    const log: MakerLogEvent[] = [];
    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
        process.env.CLOCK_FIND_PREVIEW = "0";
        generateClockAlternatives(config, { logger: quiet, makerLog: event => { log.push(event); } });
    });
    afterAll(() => {
        if (outer === undefined) delete process.env.CLOCK_FIND_PREVIEW;
        else process.env.CLOCK_FIND_PREVIEW = outer;
    });

    it("name each clock's windows and window cycle, as the confirmation of the clock that passed names them", () => {
        const examined = log.filter(event => event.event === "find_examined") as unknown as Examined[];
        const confirmed = log.filter(event => event.event === "find_confirmed") as unknown as Confirmed[];
        expect(examined.length).toBeGreaterThan(0);
        for (const event of examined) expect(event.windows).toMatch(/^\[\d+(\.\d+)?,\[/);
        expect(confirmed.length).toBeGreaterThan(0);
        for (const event of confirmed) {
            expect(examined.filter(it => it.id === event.clock && it.qualifies).map(it => it.windows)).toContain(event.windows);
        }
    });

    it("are not watched where neither a maker log nor a Find observer is given", () => {
        const watch = vi.spyOn(preview, "withFindPreview");
        try {
            generateClockAlternatives(config, { logger: quiet });
            expect(watch.mock.calls.length).toBeGreaterThan(0);
            expect(watch.mock.calls.every(([observer]) => observer === undefined)).toBe(true);
        } finally {
            watch.mockRestore();
        }
    });
});
