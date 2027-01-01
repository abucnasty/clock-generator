import { describe, expect, it } from "vitest";
import { itemRef, sameItem } from "../../data/item-ref";
import { validateConfig } from "../../crafting/plan/validate-config";
import { differencesFromSample, madeOf } from "../../../tests/import/paste-clock/pasted-configuration";
import { pastedCase, pastedTier, type PastedBuild } from "../../../tests/import/paste-clock/pasted-builds";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";

// The samples' blueprints as pastes. Each sample is a job of the record, which holds its clock; here the paste gives the sample's
// configuration, but for the values listed: what only the blueprint says (a quality, the way a belt runs past an output), and what a
// sample states otherwise (a filter on an inserter that needs none, the item of an output lane, the coal on the other lane of its belt). No clock is made: the
// pasted iron plate and stone brick builds beside this file are clocked and held to the record.

/** Each value that is not the sample's, with the sample's ids of the rows it is on (`differencesFromSample`; 0 is the setpoint) */
type Differences = Record<string, number[]>;
/** The drops on output lines that run, and those that stand alone because the setpoint asks for more copies than the blueprint holds */
type OutputLines = { drops: number; fallbacks: number } | null;
type Paired = { build: string; paste: () => PastedBuild; left_out: LeftOut; output_lines: OutputLines; differences: Differences };

const PAIRED: Paired[] = [
    {
        build: "productivity-module-80", paste: () => pastedTier("productivity-module-80", 1, { inserter: [1], chest: [1] }), left_out: { inserter: [1], chest: [1] },
        output_lines: null, differences: {
            'machine mirror: true, sample none': [1, 4, 7],
            'machine mirror: false, sample none': [8, 9],
            'inserter sink.belt_direction: 4, sample none': [2],
            'belt lanes.0.ingredient: null, sample none': [1],
            'belt lanes.1.ingredient.name: "coal", sample none': [1],
            'belt lanes.1.ingredient.quality: "normal", sample none': [1],
            'belt lanes.1.lane_end.kind: "dead_end", sample none': [1],
            'belt lanes.1.sharing: "per_copy", sample none': [1],
            'belt lanes.0.ingredient.name: none, sample "coal"': [1],
            'belt lanes.0.ingredient.quality: none, sample "normal"': [1],
            'belt lanes.1.ingredient: none, sample null': [1],
            'belt lanes.0.sharing: "shared", sample none': [2],
            'belt lanes.1.sharing: "shared", sample none': [2],
        },
    },
    // the infinity chest that a loader fills at the end of the output belt is left out by the import: no inserter touches it
    {
        build: "lithium", paste: () => pastedTier("lithium", 1, {}, { chest: [4] }), left_out: {},
        output_lines: { drops: 6, fallbacks: 0 }, differences: {
            'machine quality: "legendary", sample none': [1, 2, 3, 4, 5, 6, 7, 8],
            'machine mirror: true, sample none': [1],
            'machine mirror: false, sample none': [2],
            'inserter sink.belt_direction: 4, sample none': [3, 6, 11, 12],
            'inserter sink.belt_direction: 0, sample none': [15],
            'inserter sink.belt_direction: 8, sample none': [16],
        },
    },
    // the chest at the end of the output belt is left out, as on the lithium build
    {
        build: "steel", paste: () => pastedTier("steel", 1, {}, { chest: [1] }), left_out: {},
        output_lines: null, differences: {
            'machine quality: "legendary", sample none': [1, 2],
            'inserter sink.belt_direction: 4, sample none': [3],
            'belt lanes.0.ingredient: null, sample none': [1],
            'belt lanes.0.ingredient.name: none, sample "steel-plate"': [1],
            'belt lanes.0.ingredient.quality: none, sample "normal"': [1],
        },
    },
    {
        build: "grenade-240", paste: () => pastedCase("grenade-240"), left_out: {},
        output_lines: { drops: 0, fallbacks: 4 }, differences: {
            'whole setpoint.copy_offset.x: none, sample 12': [0],
            'whole setpoint.copy_offset.y: none, sample 0': [0],
            'machine mirror: true, sample none': [3],
            'drill productivity: 79990, sample 80010': [1, 2, 3, 4],
            'inserter sink.drop.lane: none, sample 2': [1, 2],
            'inserter sink.drop.position: none, sample 3': [1, 7],
            'inserter sink.drop.position: none, sample 0': [2, 8],
            'inserter sink.drop.lane: none, sample 1': [7, 8],
            'belt lanes.0.sharing: "shared", sample none': [1],
            'belt lanes.1.sharing: "shared", sample none': [1],
        },
    },
    {
        build: "electronic-circuit-2-front-straight-end", paste: () => pastedCase("electronic-circuit-2-front-straight-end"), left_out: { inserter: [1, 2], chest: [1, 2] },
        output_lines: null, differences: {
            'machine quality: "normal", sample none': [1],
            'inserter source.path_position.1: 7.5, sample none': [1],
            'inserter source.path_position.2: 7.5, sample none': [1],
            'inserter source.pickup_capture.status: "supported", sample none': [1],
            'inserter source.pickup_capture.model: "belt", sample none': [1],
            'inserter source.pickup_capture.model_version: 2, sample none': [1],
            'inserter source.pickup_capture.entity_type: "transport-belt", sample none': [1],
            'inserter source.pickup_capture.entity_name: "turbo-transport-belt", sample none': [1],
            'belt flow_direction: 4, sample none': [1],
            'chest remove_unfiltered_items: false, sample none': [2],
        },
    },
    {
        build: "metallurgic-45", paste: () => pastedCase("metallurgic-45"), left_out: { inserter: [1, 2, 3, 4, 5, 6, 7, 8], chest: [1, 2, 3, 4, 5, 6, 7, 8] },
        output_lines: null, differences: {
            'machine quality: "legendary", sample none': [1, 2, 3, 4],
            'machine mirror: false, sample none': [1, 2, 3, 4],
            'inserter prototype: "stack-inserter", sample none': [1, 2, 3, 4, 5, 6, 7, 8],
            'inserter quality: "legendary", sample none': [1, 2, 3, 4, 5, 6, 7, 8],
            'inserter filters.0.name: none, sample "carbon"': [1],
            'inserter filters.0.quality: none, sample "normal"': [1, 2, 3, 4, 5, 6, 7, 8],
            'inserter filters.0.name: none, sample "tungsten-carbide"': [2],
            'inserter filters.0.name: none, sample "metallurgic-science-pack"': [3],
            'inserter source.pickup_layout: "side-straight", sample none': [4, 5, 6, 7],
            'inserter source.path_position.1: 17.5, sample none': [4],
            'inserter source.path_position.2: 17.5, sample none': [4],
            'inserter source.pickup_capture.status: "supported", sample none': [4, 5, 6, 7],
            'inserter source.pickup_capture.model: "belt", sample none': [4, 5, 6, 7],
            'inserter source.pickup_capture.model_version: 2, sample none': [4, 5, 6, 7],
            'inserter source.pickup_capture.entity_type: "transport-belt", sample none': [4, 5, 6, 7],
            'inserter source.pickup_capture.entity_name: "turbo-transport-belt", sample none': [4, 5, 6, 7],
            'inserter filters.0.name: none, sample "tungsten-ore"': [4, 5, 7],
            'inserter filters.1.name: none, sample "tungsten-ore"': [4, 5, 7],
            'inserter filters.1.quality: none, sample "normal"': [4, 5, 6, 7],
            'inserter source.path_position.1: 19.5, sample none': [5],
            'inserter source.path_position.2: 19.5, sample none': [5],
            'inserter source.path_position.1: 9.5, sample none': [6],
            'inserter source.path_position.2: 9.5, sample none': [6],
            'inserter filters.0.name: none, sample "coal"': [6],
            'inserter filters.1.name: none, sample "coal"': [6],
            'inserter source.path_position.1: 37.37109375, sample none': [7],
            'inserter source.path_position.2: 35.89453125, sample none': [7],
            'inserter filters.0.name: none, sample "tungsten-plate"': [8],
            'belt flow_direction: none, sample 4': [1],
            // 17 tiles from the feeders at x -451.5 to the first taker of ore at x -434.5. The belt turns between its takers, so its entrances are not given
            'belt lanes.0.supply_tiles: 17, sample none': [1],
            'belt lanes.1.supply_tiles: 17, sample none': [1],
        },
    },
    {
        build: "processing-unit-80-circuit-export", paste: () => pastedCase("processing-unit-80-circuit-export"), left_out: { inserter: [1, 2, 3, 4], chest: [1, 2, 3, 4] },
        output_lines: null, differences: {
            'machine mirror: false, sample none': [1, 3, 9],
            'machine mirror: true, sample none': [2, 8],
            'inserter source.path_position.1: 15.90234375, sample none': [1],
            'inserter source.path_position.2: 15.1640625, sample none': [1],
            'inserter source.path_position.1: 15.1640625, sample none': [10],
            'inserter source.path_position.2: 15.90234375, sample none': [10],
            'inserter sink.belt_direction: 8, sample none': [16, 24],
            'inserter sink.belt_direction: 0, sample none': [17, 23],
            'inserter prototype: "stack-inserter", sample none': [23, 24],
            'inserter quality: "legendary", sample none': [23, 24],
            'belt flow_direction: 4, sample none': [2],
            'belt lanes.0.ingredient: null, sample none': [3],
            'belt lanes.0.ingredient.name: none, sample "processing-unit"': [3],
            'belt lanes.0.ingredient.quality: none, sample "normal"': [3],
            'belt lanes.1.ingredient: null, sample none': [4],
            'belt lanes.1.ingredient.name: none, sample "processing-unit"': [4],
            'belt lanes.1.ingredient.quality: none, sample "normal"': [4],
        },
    },
    {
        build: "production-science-120", paste: () => pastedCase("production-science-120"), left_out: { inserter: [1, 2], chest: [1, 2] },
        output_lines: { drops: 0, fallbacks: 1 }, differences: {
            'whole setpoint.copy_offset.x: none, sample 10': [0],
            'whole setpoint.copy_offset.y: none, sample 0': [0],
            'machine quality: "legendary", sample none': [1, 2, 3, 4],
            'machine mirror: false, sample none': [3, 4],
            'inserter sink.belt_direction: 8, sample none': [1],
            'inserter prototype: "stack-inserter", sample none': [1, 2, 3, 4, 5],
            'inserter quality: "legendary", sample none': [1, 2, 3, 4, 5],
            'inserter filters.0.name: none, sample "production-science-pack"': [1],
            'inserter filters.0.quality: none, sample "normal"': [1, 2, 3, 4],
            'inserter filters.0.name: none, sample "iron-stick"': [2],
            'inserter filters.0.name: none, sample "rail"': [3],
            'inserter filters.0.name: none, sample "steel-plate"': [4],
            'inserter source.pickup_layout: "side-straight", sample none': [5],
            'inserter source.pickup_capture.status: "supported", sample none': [5],
            'inserter source.pickup_capture.model: "belt", sample none': [5],
            'inserter source.pickup_capture.model_version: 2, sample none': [5],
            'inserter source.pickup_capture.entity_type: "transport-belt", sample none': [5],
            'inserter source.pickup_capture.entity_name: "turbo-transport-belt", sample none': [5],
            'belt lanes.0.sharing: "shared", sample none': [1, 2],
            'belt lanes.1.sharing: "shared", sample none': [1, 2],
            // from the feeders at x 1049.5 to the taker at x 1060.5
            'belt lanes.0.supply_tiles: 11, sample none': [2],
            'belt lanes.1.supply_tiles: 11, sample none': [2],
            // the entrance at x 1051.5; the one at x 1061.5 has no exit in the blueprint
            'belt lanes.0.underground_entrances.0: -9, sample none': [2],
            'belt lanes.1.underground_entrances.0: -9, sample none': [2],
        },
    },
];

const outputLinesOf = ({ output_lines: lines }: PastedBuild["config"]): OutputLines => lines === undefined ? null
    : { drops: "drops" in lines ? lines.drops.length : 0, fallbacks: lines.fallbacks.length };

describe.each(PAIRED)("a pasted blueprint of the $build sample", ({ paste, left_out, output_lines, differences }) => {
    const { settled, config, sample, units, pairing } = paste();

    it("holds one unit of the sample and has every question answered by the file", () => {
        expect(units).toBe(1);
        expect(settled.unanswered).toEqual([]);
    });

    it("pairs every entity with the sample's, one to one, but those it leaves out", () => {
        expect(pairing!.failures).toEqual([]);
        expect(pairing!.left_out).toEqual({ machine: [], drill: [], inserter: [], chest: [], ...left_out });
    });

    it("gives the sample's configuration, but for the values listed", () => {
        expect(differencesFromSample(config, sample, pairing!)).toEqual(differences);
        expect(outputLinesOf(config)).toEqual(output_lines);
        expect(() => validateConfig(config)).not.toThrow();
    });
});

// Several units of the sample in one blueprint: the paste is one copy that holds what the units hold, with the inserters that fill its belts
const SEVERAL = [
    {
        build: "electromagnetic-240", units: 2, rate: 96, output_lines: { drops: 0, fallbacks: 2 },
        made: {
            'machine electromagnetic-science-pack: speed 89.625, productivity 175': 4,
            'machine processing-unit-recycling: speed 14.7805, productivity 0': 2,
            'machine supercapacitor: speed 63.75, productivity 175': 2,
            'inserter from a chest (infinity-chest) to a belt of accumulator and accumulator: hand 16, filters ': 2,
            'inserter from a chest (infinity-chest) to a belt of superconductor and holmium-plate: hand 16, filters ': 2,
            'inserter from a chest (infinity-chest) to a belt of processing-unit and nothing: hand 16, filters ': 1,
            'inserter from a chest (infinity-chest) to a belt of battery and nothing: hand 16, filters ': 1,
            'inserter from a belt of accumulator and accumulator to the electromagnetic-science-pack machine: hand 16, filters ': 4,
            'inserter from a belt of processing-unit and nothing to the processing-unit-recycling machine: hand 16, filters processing-unit': 2,
            'inserter from the processing-unit-recycling machine to a belt of nothing and advanced-circuit: hand 16, filters advanced-circuit': 2,
            'inserter from a chest (buffer-chest) to a chest (infinity-chest): hand 16, filters ': 4,
            'inserter from the electromagnetic-science-pack machine to a chest (buffer-chest): hand 16, filters ': 4,
            'inserter from the supercapacitor machine to the electromagnetic-science-pack machine: hand 16, filters ': 4,
            'inserter from a belt of superconductor and holmium-plate to the supercapacitor machine: hand 16, filters ': 2,
            'inserter from a belt of battery and nothing to the supercapacitor machine: hand 16, filters ': 2,
        },
    },
    {
        build: "logistic-240", units: 22, rate: 480, output_lines: { drops: 22, fallbacks: 0 },
        made: {
            'machine logistic-science-pack: speed 68.890625, productivity 100': 22,
            'inserter from a chest (infinity-chest) to a belt of transport-belt and transport-belt: hand 16, filters ': 4,
            'inserter from a chest (infinity-chest) to a belt of inserter and inserter: hand 16, filters ': 4,
            'inserter from the logistic-science-pack machine to a belt of logistic-science-pack and logistic-science-pack: hand 16, filters ': 20,
            'inserter from a belt of transport-belt and inserter to the logistic-science-pack machine: hand 16, filters ': 11,
            'inserter from a belt of inserter and transport-belt to the logistic-science-pack machine: hand 16, filters ': 11,
            'inserter from the logistic-science-pack machine to a belt of nothing and logistic-science-pack: hand 16, filters ': 1,
            'inserter from the logistic-science-pack machine to a belt of logistic-science-pack and nothing: hand 16, filters ': 1,
        },
    },
];

describe.each(SEVERAL)("a pasted blueprint of $units units of the $build sample", ({ build, units, rate, output_lines, made }) => {
    const pasted = pastedTier(build, units);

    it("holds the units and has every question answered by the file", () => {
        expect(pasted.units).toBe(units);
        expect(pasted.settled.unanswered).toEqual([]);
    });

    it("gives one copy with the machines of every unit, at the rate of the units", () => {
        expect(pasted.config.setpoint).toMatchObject({ item: pasted.sample.setpoint.item, copies: 1, items_per_second: rate });
        expect(madeOf(pasted.config)).toEqual(made);
        expect(outputLinesOf(pasted.config)).toEqual(output_lines);
        const machinesOf = (config: PastedBuild["config"]) => Object.entries(madeOf(config)).filter(([text]) => text.startsWith("machine "));
        expect(Object.fromEntries(machinesOf(pasted.config))).toEqual(Object.fromEntries(machinesOf(pasted.sample).map(([text, count]) => [text, count * units])));
        expect(() => validateConfig(pasted.config)).not.toThrow();
    });
});

describe("a pasted blueprint of the processing unit 80 circuit export sample", () => {
    const { settled: { outcome } } = pastedCase("processing-unit-80-circuit-export");

    it("leaves out the four throttles and their chests, and gives the circuit belt the sample's export: 40 an item a second on each lane, no end", () => {
        const belt = outcome.belts.find((b) => b.lanes.every((l) => sameItem(l.ingredient, itemRef("electronic-circuit"))));
        expect(belt?.strategy).toBe("export");
        expect(belt?.lanes.map((l) => [(l as { consumption_per_second?: number }).consumption_per_second, l.lane_end])).toEqual([[40, undefined], [40, undefined]]);
        expect(outcome.inserters).toHaveLength(24 + 4);
        expect(outcome.chests).toHaveLength(4);
    });

    it("takes the sample's productivities: 150 for casting and electronic circuits, 175 for advanced circuits and 300 for processing units", () => {
        expect([...new Set(outcome.machines.map((m) => m.productivity))].sort((a, b) => a - b)).toEqual([150, 175, 300]);
    });
});
