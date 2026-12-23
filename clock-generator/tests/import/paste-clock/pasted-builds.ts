/** The samples' blueprints as pastes, with every question answered and no clock made: the configuration of each and its pairing with the sample. */
import * as fs from "fs";
import * as path from "path";
import type { Config } from "../../../src/config/schema";
import type { FactorioData } from "../../../src/data/factorio-data-types";
import type { ImportInputs } from "../../../src/import";
import {
    pairByIdMap, pairWithSample, pasteConfigOf, pasteSetpointOf, settleAnswers, unitsOf,
    type Dropped, type IdMap, type LeftOut, type Pairing, type PasteAnswers, type Point, type ReadFile, type SampleFile, type Settled,
} from "./paste-clock-helpers";
import { parsed } from "./pasted-configuration";

const ENGINE = path.resolve(__dirname, "../../..");
const text = (file: string) => fs.readFileSync(path.join(ENGINE, file), "utf8");
const json = <T>(file: string) => JSON.parse(text(file)) as T;
const data = () => json<FactorioData>("resources/data-filtered.json");

export type PastedBuild = {
    settled: Settled;
    config: Config;
    sample: Config;
    /** The import's machines over the sample's, or null where that is no whole number */
    units: number | null;
    /** Null where the blueprint holds several units: a row of the sample then has several partners */
    pairing: Pairing | null;
};

type TierBuild = { name: string; blueprint: string; read: string; read_kind: string; frame: { translation: Point }; research: ImportInputs["research"] };
type PasteCase = { scaffold: string; sample: string; translation: Point; research: ImportInputs["research"]; id_map: IdMap; left_out: LeftOut; answers?: PasteAnswers; read: ReadFile };

/** A build of src/import/fixtures/assemble/tier1.json that holds `units` of its sample; one unit pairs with the sample by position */
export function pastedTier(name: string, units: number, left_out: LeftOut = {}, dropped: Dropped = {}): PastedBuild {
    const build = json<{ builds: TierBuild[] }>("src/import/fixtures/assemble/tier1.json").builds.find((it) => it.name === name)!;
    const sample = json<SampleFile & ReadFile>(build.blueprint.replace(/\.scaffold$/, ".json"));
    const positioned = json<ReadFile>(`src/import/fixtures/assemble/${build.read}`);
    const translation = build.frame.translation;
    const settled = settleAnswers({
        name, text: text(build.blueprint).trim(), data: data(), source: build.read_kind === "config" ? sample : positioned, translation, research: build.research,
        setpoint: { item: sample.setpoint.item, copies: units === 1 ? sample.setpoint.copies : 1 },
    });
    return {
        settled, config: parsed(pasteConfigOf(settled.outcome, pasteSetpointOf(sample.setpoint, units))), sample: parsed(sample),
        units: unitsOf(settled.outcome.machines.length, sample.machines!.length),
        pairing: units === 1 ? pairWithSample(settled.outcome, translation, positioned, sample, left_out, dropped) : null,
    };
}

export const pasteCaseOf = (name: string) => json<PasteCase>(`src/import/paste-clock/cases/${name}.json`);

/** A build of src/import/paste-clock/cases/<name>.json: one unit of its sample, paired by the case's id map */
export function pastedCase(name: string): PastedBuild {
    const it = pasteCaseOf(name);
    const sample = json<SampleFile & ReadFile>(it.sample);
    const settled = settleAnswers({
        name, text: text(it.scaffold).trim(), data: data(), source: it.read, translation: it.translation, research: it.research,
        setpoint: { item: sample.setpoint.item, copies: sample.setpoint.copies }, ...(it.answers !== undefined && { answers: it.answers }),
    });
    return {
        settled, config: parsed(pasteConfigOf(settled.outcome, pasteSetpointOf(sample.setpoint, 1))), sample: parsed(sample),
        units: unitsOf(settled.outcome.machines.length, sample.machines!.length), pairing: pairByIdMap(settled.outcome, sample, it.id_map, it.left_out),
    };
}
