/**
 * The shared tests of the pastes in `src/import/paste-clock/` whose clock is generated: each file calls the suite inside its own
 * `describe`, so each file keeps one `beforeAll`, one generation and its own shard. The other pastes are held to their samples with no
 * clock made (`src/import/paste-clock/configurations.test.ts`).
 */
import * as fs from "fs";
import * as path from "path";
import { beforeAll, expect, it } from "vitest";
import type { FactorioData } from "../src/data/factorio-data-types";
import type { ImportInputs } from "../src/import/index";
import {
    pasteClock, type Dropped, type LeftOut, type PasteClockRun, type Point, type ReadFile, type RecordedClock, type SampleFile,
} from "./import/paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "..");
const FIXTURES = path.join(ENGINE, "src", "import", "fixtures", "assemble");
const read = (file: string) => fs.readFileSync(file, "utf8");
const data = () => JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as FactorioData;
const recordOf = (record: string) => JSON.parse(read(path.join(ENGINE, "record", `${record}.json`))) as RecordedClock;

type Tier1Build = { name: string; blueprint: string; read: string; read_kind: string; frame: { translation: Point }; research: ImportInputs["research"] };

export type TierSuite = {
    build: string;
    record: string;
    units: number;
    left_out: LeftOut;
    dropped?: Dropped;
    search_deeper?: boolean;
    /**
     * Pairs the paste with the sample one to one and holds its clock to the record's (moved: false, equal) or to another clock
     * (moved: true). Without it, the suite asks only for a clock for the whole build.
     */
    paired?: { moved: boolean };
};

/** A build of fixtures/assemble/tier1.json, pasted and paired with its sample by position. Returns the run, set in `beforeAll`. */
export function tierSuite(suite: TierSuite): () => PasteClockRun {
    const build = (JSON.parse(read(path.join(FIXTURES, "tier1.json"))) as { builds: Tier1Build[] }).builds.find((b) => b.name === suite.build)!;
    let run: PasteClockRun;

    beforeAll(async () => {
        const sample_file = path.join(ENGINE, build.blueprint.replace(/\.scaffold$/, ".json"));
        const positioned = JSON.parse(read(path.join(FIXTURES, build.read))) as ReadFile;
        run = await pasteClock({
            name: suite.build,
            text: read(path.join(ENGINE, build.blueprint)).trim(),
            data: data(),
            source: build.read_kind === "config" ? (JSON.parse(read(sample_file)) as ReadFile) : positioned,
            positioned,
            translation: build.frame.translation,
            research: build.research,
            sample: JSON.parse(read(sample_file)) as SampleFile,
            units: suite.units,
            left_out: suite.left_out,
            search_deeper: suite.search_deeper,
            ...(suite.dropped !== undefined && { dropped: suite.dropped }),
            record: recordOf(suite.record),
        });
    });

    it("holds the units of the sample and has every question answered by the file", () => {
        expect(run.units_found).toBe(suite.units);
        expect(run.settled.unanswered).toEqual([]);
    });

    if (suite.paired !== undefined) {
        it("pairs every entity with the sample's, one to one, but those it leaves out", () => {
            expect(run.pairing.failures).toEqual([]);
            expect(run.pairing.left_out).toEqual({ machine: [], drill: [], inserter: [], chest: [], ...suite.left_out });
        });
    }

    it("generates a clock", () => {
        expect(run.error).toBeNull();
        expect(run.summary).not.toBeNull();
    });

    if (suite.paired === undefined) {
        it("selects a clock for the whole build", () => {
            expect(run.summary?.verdict).toBeDefined();
        });
    } else {
        const { moved } = suite.paired;
        it(!moved ? "selects the clock of the record, or the same clock under the sample's ids" : "still selects a clock that is not the record's", () => {
            const why = run.comparison?.differences.join("; ");
            if (!moved) expect(run.comparison?.state, why).toMatch(/^equal/);
            else expect(run.comparison?.state, why).toBe("moved");
        });
    }

    return () => run;
}
