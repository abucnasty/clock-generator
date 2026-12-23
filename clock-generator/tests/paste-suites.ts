/**
 * The shared tests of `src/import/paste-clock/*.generation.test.ts`: each file calls one of these inside its own `describe`, so
 * each file keeps one `beforeAll`, one generation and its own shard. Whether the build's clock moved from the record is pinned
 * by the caller, never read from moves.json.
 */
import * as fs from "fs";
import * as path from "path";
import { beforeAll, expect, it } from "vitest";
import type { FactorioData } from "../src/data/factorio-data-types";
import type { ImportInputs } from "../src/import/index";
import {
    pasteClock, pasteConfigOf, pasteSetpointOf, settleAnswers, type Dropped, type IdMap, type LeftOut, type PasteClockRun, type Point, type ReadFile, type RecordedClock, type SampleFile,
} from "./import/paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "..");
const PASTE_CLOCK = path.join(ENGINE, "src", "import", "paste-clock");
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
    /**
     * Pairs the paste with the sample one to one and holds its clock to the record's (moved: false, equal) or to another clock
     * (moved: true). Without it, the suite asks only for a clock for the whole build.
     */
    paired?: { moved: boolean };
};

/** The files of a build of fixtures/assemble/tier1.json: its scaffold, its sample and the reads that answer and place it */
function tierBuildOf(name: string) {
    const build = (JSON.parse(read(path.join(FIXTURES, "tier1.json"))) as { builds: Tier1Build[] }).builds.find((b) => b.name === name)!;
    const sample = JSON.parse(read(path.join(ENGINE, build.blueprint.replace(/\.scaffold$/, ".json"))));
    const positioned = JSON.parse(read(path.join(FIXTURES, build.read))) as ReadFile;
    return { name, text: read(path.join(ENGINE, build.blueprint)).trim(), data: data(), source: build.read_kind === "config" ? (sample as ReadFile) : positioned,
        positioned, translation: build.frame.translation, research: build.research, sample: sample as SampleFile };
}

/** The configuration a build of fixtures/assemble/tier1.json gives when it is pasted, with no clock made */
export function pastedConfigOf(name: string, units: number) {
    const { sample, ...build } = tierBuildOf(name);
    const settled = settleAnswers({ ...build, setpoint: { item: sample.setpoint.item, copies: units === 1 ? sample.setpoint.copies : 1 } });
    return { settled, config: pasteConfigOf(settled.outcome, pasteSetpointOf(sample.setpoint, units)) };
}

/** A build of fixtures/assemble/tier1.json, pasted and paired with its sample by position. Returns the run, set in `beforeAll`. */
export function tierSuite(suite: TierSuite): () => PasteClockRun {
    let run: PasteClockRun;

    beforeAll(async () => {
        run = await pasteClock({
            ...tierBuildOf(suite.build),
            units: suite.units,
            left_out: suite.left_out,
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

type Case = { scaffold: string; sample: string; record: string; translation: Point; research: ImportInputs["research"]; id_map: IdMap; left_out: LeftOut; read: ReadFile };

/**
 * A build of paste-clock/cases/<build>.json, pasted and paired with its sample by the case's id map. A moved build must
 * have an entry in moves.json and move the way it says; a build that is not moved must have none.
 */
export function mappedSuite(build: string, moved: boolean): void {
    const sample_case = JSON.parse(read(path.join(PASTE_CLOCK, "cases", `${build}.json`))) as Case;
    const MOVES = JSON.parse(read(path.join(PASTE_CLOCK, "moves.json"))) as Record<string, { direction: string; cause: string }>;
    let run: PasteClockRun;

    beforeAll(async () => {
        run = await pasteClock({
            name: build,
            text: read(path.join(ENGINE, sample_case.scaffold)).trim(),
            data: data(),
            source: sample_case.read,
            positioned: sample_case.read,
            translation: sample_case.translation,
            research: sample_case.research,
            sample: JSON.parse(read(path.join(ENGINE, sample_case.sample))) as SampleFile,
            units: 1,
            left_out: sample_case.left_out,
            id_map: sample_case.id_map,
            record: recordOf(sample_case.record),
        });
    });

    it("holds one unit of the sample and has every question answered by the file", () => {
        expect(run.units_found).toBe(1);
        expect(run.settled.unanswered).toEqual([]);
    });

    it("pairs every entity with the sample's by the id map, but those it leaves out", () => {
        expect(run.pairing.failures).toEqual([]);
        expect(run.pairing.left_out).toEqual({ machine: [], drill: [], inserter: [], chest: [], ...sample_case.left_out });
    });

    it("generates a clock", () => {
        expect(run.error).toBeNull();
        expect(run.summary).not.toBeNull();
    });

    if (moved) {
        it("selects a clock that is not the record's, in the way moves.json says", () => {
            expect(MOVES[build], "moves.json has no entry for this build").toBeDefined();
            expect(run.comparison?.state, run.comparison?.differences.join("; ")).toBe("moved");
            expect(run.direction).toBe(MOVES[build].direction);
        });
    } else {
        it("selects the record's clock under the entity id map", () => {
            expect(MOVES[build], "moves.json has an entry for a build that is not moved").toBeUndefined();
            expect(run.comparison?.state, run.comparison?.differences.join("; ")).toBe("equal under the id map");
        });
    }
}
