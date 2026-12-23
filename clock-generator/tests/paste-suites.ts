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
    pasteClock, pasteConfigOf, pasteSetpointOf, settleAnswers, type Dropped, type LeftOut, type PasteClockRun, type Point, type ReadFile, type RecordedClock, type SampleFile,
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
};

/** The files of a build of fixtures/assemble/tier1.json: its scaffold, its sample and the reads that answer and place it */
export function tierBuildOf(name: string) {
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

    it("pairs every entity with the sample's, one to one, but those it leaves out", () => {
        expect(run.pairing.failures).toEqual([]);
        expect(run.pairing.left_out).toEqual({ machine: [], drill: [], inserter: [], chest: [], ...suite.left_out });
    });

    it("generates a clock", () => {
        expect(run.error).toBeNull();
        expect(run.summary).not.toBeNull();
    });

    it("selects the clock of the record, or the same clock under the sample's ids", () => {
        expect(run.comparison?.state, run.comparison?.differences.join("; ")).toMatch(/^equal/);
    });

    return () => run;
}
