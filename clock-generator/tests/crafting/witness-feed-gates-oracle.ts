// The saved witness of the Super Capacitor build at 960/11 a second (src/crafting/fixtures/witness-feed-gates.json.zst): the bus of each
// feed gate and the mask of each arm, witnessed apart from the generator. Read by witness-feed-gates.generation.test.ts
// and by the checks of the record's job of this build (tests/game/builds/job-checks/variants.ts).
import path from "node:path";
import { decompressed } from "../committed-data.cjs";
import { OpenRange } from "../../src/data-types";
import { coverWitnessMasks, witnessWindows, type WitnessBus } from "../../src/crafting/plan/witness-feed-gates";

export type PackedMask = { arm: string; bits: string; sha256: string };

export const oracle = JSON.parse(decompressed(path.join(__dirname, "../../src/crafting/fixtures/witness-feed-gates.json.zst"))) as {
    period: number; buses: WitnessBus[]; masks: PackedMask[];
} & Record<"narrowProducerMasks" | "narrowMixedMasks", PackedMask[]>;

/** The four output arms and the items each puts out in one window cycle */
export const terminal = new Map([["inserter:7", 3968], ["inserter:11", 3776], ["inserter:21", 3776], ["inserter:24", 3968]]);

/** The bus cover of saved masks */
export function programFor(masks: readonly PackedMask[]) {
    const period = oracle.period;
    const bits = new Map(masks.map(({ arm, bits }) => {
        const packed = Buffer.from(bits, "base64");
        return [arm, Uint8Array.from({ length: period }, (_, tick) => (packed[tick >>> 3] >>> (tick & 7)) & 1)];
    }));
    const program = coverWitnessMasks(period, oracle.buses, bits, []);
    if (program === null) throw new Error("Expected a bus cover for the saved masks.");
    return program;
}

/** The windows with the producers' arms narrowed to the saved masks that leave them short */
export function withNarrowProducers(windows: ReadonlyMap<string, OpenRange[]>): Map<string, OpenRange[]> {
    return new Map([...windows, ...witnessWindows(programFor(oracle.narrowProducerMasks))]);
}

/** The windows with the mixed-belt arms narrowed to the saved masks that leave them short */
export function withNarrowMixed(windows: ReadonlyMap<string, OpenRange[]>): Map<string, OpenRange[]> {
    return new Map([...windows, ...witnessWindows(programFor(oracle.narrowMixedMasks))]);
}
