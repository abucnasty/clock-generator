import { askCorePart, inputLimitOf, type PartHand, type PartStep } from "../../../core/core-part";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import {expect, test} from "vitest";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {withEveryLaneEnd} from "../../../../src/entities/traits/lane-ends";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {game_fixture_paths} from "../../helpers/fixture-paths";
import {composeProbeSource} from "../../helpers/probe-source";
import {BELT_SPEEDS, blueprintAtSpeed, configAtSpeed} from "../../helpers/belt-speed-fixtures";
import {verifySplitterSpeedReport} from "./splitter-speed-research";

interface Stack {id: number; at: number; count: number; item: string}
interface Line {length: number; stacks: Stack[] | Record<string, never>}
interface Hand {held: number; held_item?: string; lanes: Line[]}
interface Sample {
    tick: number; hands: Hand[]; pieces: {lines: Line[]}[];
    inputs: {name: string; count: number}[] | Record<string, never>;
    output: {name: string; count: number}[] | Record<string, never>;
    crafting_progress: number; products_finished: number;
}
const stacks = (line: Line): Stack[] => Object.values(line.stacks);
const priority_ticks = [[2, 3, 4, 5], [13, 14, 15, 17], [28, 29, 30, 31], [58, 59, 60, 61]];
const original_items = [["iron-plate", "copper-cable", "iron-plate", "copper-cable"], Array(4).fill("copper-cable")];
const measured: Record<string, {items: string[][]; ticks: number[][][]; products: number}> = {
    original: {items: original_items, ticks: [priority_ticks, priority_ticks], products: 27},
    swapped: {
        items: [Array(5).fill("copper-cable"), ["iron-plate", "copper-cable", "iron-plate", "copper-cable"]],
        ticks: [[...priority_ticks, [88, 89, 90, 91]], [...priority_ticks.slice(0, 3), [58, 59, 60, 88]]], products: 27,
    },
    "swapped-left-mirrored": {
        items: [["iron-plate", ...Array(4).fill("copper-cable")], ["iron-plate", ...Array(3).fill("copper-cable")]],
        ticks: [
            [priority_ticks[0], priority_ticks[1], [25, 26, 27, 29], [70, 71, 72, 73], [100, 101, 102, 103]],
            [priority_ticks[0], priority_ticks[1], [25, 26, 27, 29], [70, 71, 72, 100]],
        ], products: 24,
    },
    "no-priority": {
        items: original_items,
        ticks: [
            [[2, 3, 4, 7], [15, 16, 17, 21], [30, 31, 32, 35], [60, 61, 62, 65]],
            [[2, 3, 4, 7], [15, 16, 19, 23], [31, 32, 35, 39], [60, 61, 62, 65]],
        ], products: 27,
    },
    "no-priority-blocked-drain": {
        items: original_items,
        ticks: [
            [[2, 3, 4, 5], [13, 14, 15, 18], [28, 29, 30, 31], [58, 59, 60, 63]],
            [[2, 3, 4, 5], [13, 14, 15, 16], [28, 29, 30, 31], [58, 59, 60, 61]],
        ], products: 27,
    },
    "swapped-right-unmirrored": {
        items: Array.from({length: 2}, () => ["copper-cable", "copper-cable", "iron-plate", "copper-cable"]),
        ticks: Array.from({length: 2}, () => [priority_ticks[0], priority_ticks[1], [25, 26, 27, 29], [82, 83, 84, 85]]),
        products: 21,
    },
    "upstream-no-priority": {
        items: original_items,
        ticks: [
            [[2, 3, 4, 7], [15, 16, 17, 21], [30, 31, 32, 35], [60, 61, 62, 65]],
            [priority_ticks[0], priority_ticks[1], [30, 31, 32, 33], [60, 61, 62, 63]],
        ], products: 27,
    },
    "downstream-no-priority": {
        items: [["iron-plate", "copper-cable", "copper-cable", "iron-plate", "copper-cable"], Array(3).fill("copper-cable")],
        ticks: [
            [priority_ticks[0], priority_ticks[1], [25, 26, 30, 31], [39, 40, 41, 43], [60, 61, 62, 63]],
            [[2, 3, 4, 7], [15, 16, 19, 23], [31, 32, 35, 60]],
        ], products: 27,
    },
};

for (const speed of BELT_SPEEDS) for (const {name, swapped, leftMirrored, rightMirrored, unsetPriorities} of [
    {name: "original", swapped: false, leftMirrored: false, rightMirrored: true, unsetPriorities: []},
    {name: "swapped", swapped: true, leftMirrored: false, rightMirrored: true, unsetPriorities: []},
    {name: "swapped-left-mirrored", swapped: true, leftMirrored: true, rightMirrored: true, unsetPriorities: []},
    {name: "no-priority", swapped: false, leftMirrored: false, rightMirrored: true, unsetPriorities: [12, 20]},
    {name: "swapped-right-unmirrored", swapped: true, leftMirrored: false, rightMirrored: false, unsetPriorities: []},
    {name: "upstream-no-priority", swapped: false, leftMirrored: false, rightMirrored: true, unsetPriorities: [12]},
    {name: "downstream-no-priority", swapped: false, leftMirrored: false, rightMirrored: true, unsetPriorities: [20]},
    {name: "no-priority-blocked-drain", swapped: false, leftMirrored: false, rightMirrored: true, unsetPriorities: [12, 20]},
]) test(`${speed.name} serial splitters: ${name === "no-priority-blocked-drain" ? "no priority, blocked drain"
    : name.endsWith("-no-priority") ? `${name.replace("-no-priority", "")} priority unset only`
    : name === "no-priority" ? "no priority, original" : `right priority, ${name}`}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const replay = process.env.SPLITTER_REPLAY_DIR;
    context.skip(!replay && (!factorio || !save || !fs.existsSync(save)), "Factorio harness is not configured");
    const retained = replay ?? process.env.SPLITTER_TWO_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, speed.name, name) : fs.mkdtempSync(path.join(os.tmpdir(), "splitter-two-pickups-"));
    if (!replay && retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SPLITTER_TWO_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        const fixture = game_fixture_paths.SPLITTER_TWO_INSERTERS;
        const blocked_drain = name === "no-priority-blocked-drain";
        const config = await loadConfigFromFile(path.join(fixture, "config.json"));
        const output_priorities = [12, 20].map(id => unsetPriorities.includes(id) ? "none" : "right");
        configAtSpeed(config, speed);
        const original = fs.readFileSync(path.join(fixture, "scaffold.scaffold"), "utf8").trim();
        const decoded = JSON.parse(zlib.inflateSync(Buffer.from(original.slice(1), "base64")).toString());
        for (const id of unsetPriorities) {
            const splitter = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === id);
            expect(splitter.name).toBe("turbo-splitter");
            expect(splitter.output_priority).toBe("right");
            delete splitter.output_priority;
        }
        if (blocked_drain) {
            const drain = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 22);
            expect(drain).toMatchObject({name: "turbo-loader", type: "input"});
            decoded.blueprint.entities = decoded.blueprint.entities.filter((e: {entity_number: number}) => e.entity_number !== 22);
        }
        if (swapped) {
            const changed = [];
            for (const entity of decoded.blueprint.entities) for (const filter of entity.infinity_settings?.filters ?? []) {
                expect(["iron-plate", "copper-cable"]).toContain(filter.name);
                filter.name = filter.name === "iron-plate" ? "copper-cable" : "iron-plate";
                changed.push(entity.entity_number);
            }
            expect(changed).toEqual([1, 5, 6, 10]);
            config.belts[0].lanes.reverse();
        }
        for (const id of [14, 19]) {
            const input = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === id);
            expect(input.name).toBe("stack-inserter");
            if (id === 14 && leftMirrored) input.mirror = true;
            if (id === 19) input.mirror = rightMirrored;
            input.control_behavior = {circuit_enabled: true,
                circuit_condition: {first_signal: {type: "virtual", name: "signal-Z"}, comparator: "<", constant: 0}};
        }
        decoded.blueprint.entities.push({entity_number: 24, name: "constant-combinator", position: {x: -69.5, y: 418.5}});
        decoded.blueprint.wires = [[14, 1, 24, 1], [19, 1, 24, 1]];
        const blueprint = blueprintAtSpeed("0" + zlib.deflateSync(Buffer.from(JSON.stringify(decoded))).toString("base64"), speed);
        const lua = composeProbeSource(path.join(fixture, "probe.lua"), {leftMirrored, rightMirrored, outputPriorities: output_priorities, blockedDrain: blocked_drain, beltPrefix: speed.prefix});
        if (!replay) fs.writeFileSync(path.join(scratch, "blueprint.txt"), blueprint + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "config.json"), JSON.stringify(config, null, 2) + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "probe.generated.lua"), lua);
        const result = replay ? {recording: JSON.parse(fs.readFileSync(path.join(scratch, "recording.json"), "utf8")) as Awaited<ReturnType<typeof recordInFactorio>>["recording"]} : await recordInFactorio({factorio: factorio!, save: save!, config, blueprint, lua,
            out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"),
            ticks: 120, warmup_ticks: 1200, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 180, log() {},
        });
        const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/splitter-two-pickups.json"), "utf8")) as {
            initial: {targets: unknown[]; state: Sample}; samples: Sample[];
        };
        expect(report.initial).toMatchObject({recipe: { name: "electronic-circuit", quality: 'normal' as const }, crafting_speed: 5, machine_active: true});
        expect(report.initial.targets).toMatchObject([
            {inserter_direction: 12, mirrored: leftMirrored, output_priority: output_priorities[0], input_priority: "none"},
            {inserter_direction: 4, mirrored: rightMirrored, output_priority: output_priorities[1], input_priority: "none"},
        ]);
        expect(report.initial).toMatchObject({drain_present: !blocked_drain});
        if (speed.name !== "turbo") {
            expect(report.samples).toHaveLength(120);
            verifySplitterSpeedReport(report, fixture, scratch, `${speed.name}/${name}`, result.recording.config, `${speed.prefix}splitter`);
            return;
        }
        expect(report.samples).toHaveLength(120);
        const expected = measured[name];
        {
            for (let index = 0; index < 2; index++) {
                const hands: {item: string; ticks: number[]}[] = [];
                let before = 0;
                for (const sample of report.samples) {
                    const hand = sample.hands[index];
                    if (hand.held > before) {
                        expect(hand.held - before).toBe(4);
                        if (before === 0) hands.push({item: hand.held_item!, ticks: []});
                        expect(hand.held_item).toBe(hands.at(-1)!.item);
                        hands.at(-1)!.ticks.push(sample.tick);
                    }
                    before = hand.held;
                }
                expect(hands.map(h => h.item)).toEqual(expected.items[index]);
                expect(hands.map(h => h.ticks)).toEqual(expected.ticks[index]);
            }
            expect(report.samples.at(-1)!.products_finished).toBe(expected.products);
        }
        for (let index = 0; index < 2; index++) {
            const preferred_line = (index === 0 ? leftMirrored : rightMirrored) ? 8 : 7;
            const item = (preferred_line === 7) !== swapped ? "iron-plate" : "copper-cable";
            const first = report.initial.state.hands[index];
            expect(first.held).toBe(0);
            expect(first.lanes).toHaveLength(8);
            expect(first.lanes.map(line => line.length)).toEqual([179 / 256, 179 / 256, 179 / 256, 179 / 256, 0.5, 0.5, 0.5, 0.5]);
            expect(stacks(first.lanes[preferred_line - 1]).map(s => [s.item, s.count, s.at]))
                .toEqual([[item, 4, 0], [item, 4, 0.25]]);
            const untouched = preferred_line === 7 ? 7 : 6;
            const trace = [];
            const first_ticks = expected.ticks[index][0];
            for (const sample of report.samples.filter(s => s.tick <= first_ticks.at(-1)!)) {
                expect(sample.inputs).toEqual({});
                expect(sample.crafting_progress).toBe(0);
                expect(sample.hands[index].held).toBe(first_ticks.filter(tick => tick <= sample.tick).length * 4);
                expect(sample.hands[index].lanes[untouched]).toEqual(first.lanes[untouched]);
                if (!first_ticks.includes(sample.tick)) continue;
                const previous = report.samples[sample.tick - 2];
                const present = new Set([...sample.hands.flatMap(h => h.lanes), ...sample.pieces.flatMap(p => p.lines)]
                    .flatMap(line => stacks(line).map(s => s.id)));
                const lost = previous.hands[index].lanes.flatMap((line, i) => stacks(line)
                    .filter(s => !present.has(s.id)).map(stack => ({line: i + 1, stack})));
                expect(lost).toHaveLength(1);
                expect(lost[0].stack).toMatchObject({item, count: 4});
                trace.push(lost[0].line);
            }
            expect(trace).toEqual(preferred_line === 7 ? [7, 1, 7, 1] : [8, 2, 8, 2]);
            if (output_priorities[index] === "none" && !blocked_drain) {
                // The refill that would finish the hand at tick 5 is instead routed to the draining north port.
                // Track the same native ID within this run; do not equate IDs between different sessions.
                const input_line = preferred_line - 7;
                const waiting = stacks(report.samples[3].hands[index].lanes[input_line]).find(s => s.at === 19 / 256)!;
                expect(waiting).toMatchObject({item, count: 4});
                expect(stacks(report.samples[4].hands[index].lanes[input_line + 4]))
                    .toContainEqual({...waiting, at: 0.25});
                for (const sample of report.samples.filter(s => s.tick >= 4 && s.tick <= 6)) {
                    expect(sample.hands[index].held).toBe(12);
                    expect(stacks(sample.hands[index].lanes[preferred_line - 1])).toEqual([]);
                }
                expect(report.samples[6].hands[index].held).toBe(16);
            }
        }
        if (blocked_drain) {
            // Backpressure has stopped every observed belt before the gate opens.
            const initial = report.initial.state;
            expect(report.samples[0].pieces).toEqual(initial.pieces);
            for (let index = 0; index < 2; index++) {
                expect(report.samples[0].hands[index].lanes).toEqual(initial.hands[index].lanes);
                const north_line = index === 0 ? 4 : 5;
                for (const sample of report.samples.slice(0, 5)) {
                    expect(sample.hands[index].lanes[north_line]).toEqual(initial.hands[index].lanes[north_line]);
                }
            }

            // Later downstream withdrawals open the through route again. Track an upstream cable stack
            // into the north output while the south pickup is empty, rather than infer routing from a pause.
            const waiting = stacks(report.samples[14].hands[0].lanes[1]).find(s => s.at === 0)!;
            expect(waiting).toMatchObject({item: "copper-cable", count: 4});
            expect(stacks(report.samples[15].hands[0].lanes[5])).toContainEqual({...waiting, at: 45 / 256});
            for (const sample of report.samples.slice(14, 17)) {
                expect(sample.hands[0].held).toBe(12);
                expect(stacks(sample.hands[0].lanes[7])).toEqual([]);
            }

            // Compare only collection with the engine's infinite backed-up supply assumption, forcing
            // the observed item and feeding the previous native inventory before each grab decision.
            // This is not a replay of the shared splitter network or its arm movements.
            const candidate = withEveryLaneEnd(structuredClone(config), "dead_end");
            candidate.inserters[1].filters = [{ name: "copper-cable", quality: "normal" }];
            const machine = `machine:${candidate.inserters[1].sink.id}`;
            const steps: PartStep[] = [], pickups: number[] = [];
            for (let tick = 13; tick <= 18; tick++) {
                const previous = report.samples[tick - 2];
                steps.push({set: {machine, item: { name: "electronic-circuit", quality: "normal" }, quantity: 0}});
                for (const item of [...Object.values(previous.inputs), ...Object.values(previous.output)]) {
                    steps.push({set: {machine, item: { name: item.name, quality: "normal" }, quantity: item.count}});
                }
                steps.push({blocked: {machine, item: { name: "copper-cable", quality: "normal" }}});
                pickups.push(steps.push({pickup: {inserter: "inserter:2", tick}}) - 1);
            }
            const {answers} = askCorePart(candidate, steps);
            const counts = pickups.map(i => {
                expect(answers[i - 1]).toBe(false);
                return (answers[i] as PartHand).quantity;
            });
            expect(counts).toEqual([4, 8, 12, 16, 16, 16]);
            expect(report.samples.slice(12, 18).map(s => s.hands[0].held)).toEqual([4, 8, 12, 12, 12, 16]);
        }
        if (name === "swapped") {
            // Classify the observed late pause with the existing engine eligibility rule, not a splitter replay.
            const machine = `machine:${config.machines[0].id}`;
            const steps: PartStep[] = [];
            for (const sample of report.samples.filter(s => s.tick >= 70 && s.tick <= 87)) {
                const previous = report.samples[sample.tick - 2];
                const cable = Object.values(previous.inputs).find(item => item.name === "copper-cable")!.count;
                steps.push({set: {machine, item: { name: "copper-cable", quality: "normal" }, quantity: cable}}, {blocked: {machine, item: { name: "copper-cable", quality: "normal" }}});
                expect(sample.hands[1].held).toBe(12);
                expect(stacks(sample.hands[1].lanes[6]).filter(s => s.item === "copper-cable")).toHaveLength(2);
            }
            const before_resume = report.samples[86];
            const resumed = Object.values(before_resume.inputs).find(item => item.name === "copper-cable")!.count;
            steps.push({set: {machine, item: { name: "copper-cable", quality: "normal" }, quantity: resumed}}, {blocked: {machine, item: { name: "copper-cable", quality: "normal" }}});
            const {build, answers} = askCorePart(config, steps);
            expect(inputLimitOf(build, machine, { name: "copper-cable", quality: "normal" })).toBe(39);
            for (let i = 1; i < answers.length - 1; i += 2) expect(answers[i]).toBe(true);
            expect(answers.at(-1)).toBe(false);
            expect(report.samples[87].hands[1].held).toBe(16);
        }
        const captures = result.recording.config.inserters.flatMap((inserter, index) =>
            inserter.source.type === "belt" && inserter.sink.type === "machine" ? [{inserter, id: index + 1}] : []);
        expect(captures).toHaveLength(2);
        for (const {inserter, id} of captures) {
            expect(inserter.source).not.toHaveProperty("pickup_length");
            expect(inserter.source).not.toHaveProperty("near_lane");
            expect(result.recording.config.pickup_warnings).toContainEqual({inserter_id: id, reason: "splitter"});
        }
    } finally { if (!retained) fs.rmSync(scratch, {recursive: true, force: true}); }
}, 240_000);
