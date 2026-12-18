import { countsUntilFull } from "../../helpers/pickup-trace";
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
import {Config} from "../../../../src/config";

interface Stack {id: number; at: number; count: number; item: string}
interface Line {length: number; stacks: Stack[] | Record<string, never>}
interface Sample {
    tick: number; held: number; held_item?: string; lines: Line[];
    downstream: Line[];
    inputs: unknown; output: unknown; crafting_progress: number;
}
const stacks = (line: Line): Stack[] => Object.values(line.stacks);

function ordinaryBeltHand(config: Config, backed_up: boolean, item = "iron-plate", start_tick = 0): number[] {
    const candidate = withEveryLaneEnd(structuredClone(config), backed_up ? "dead_end" : "infinite");
    candidate.inserters[1].filters = [{ name: item, quality: "normal" }];
    return countsUntilFull(candidate, "inserter:2", start_tick, 10, item);
}

for (const speed of BELT_SPEEDS) for (const {name, swapped, mirrored, label} of [
    {name: "original", swapped: false, mirrored: false, label: ""},
    {name: "swapped", swapped: true, mirrored: false, label: " (ingredients swapped)"},
    {name: "swapped-mirrored", swapped: true, mirrored: true, label: " (ingredients swapped, mirrored)"},
    {name: "blocked-drain", swapped: false, mirrored: false, label: " (drain removed)"},
    {name: "no-priority", swapped: false, mirrored: false, label: " (priority unset)"},
    {name: "no-priority-blocked-drain", swapped: false, mirrored: false, label: " (priority unset, drain removed)"},
]) test(`${speed.name} splitter: direct pickup from its output${label}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const replay = process.env.SPLITTER_REPLAY_DIR;
    context.skip(!replay && (!factorio || !save || !fs.existsSync(save)), "Factorio harness is not configured");
    const retained = replay ?? process.env.SPLITTER_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, speed.name, name) : fs.mkdtempSync(path.join(os.tmpdir(), "splitter-pickup-"));
    if (!replay && retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SPLITTER_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        const fixture = game_fixture_paths.SPLITTER;
        const line7_item = swapped ? "copper-cable" : "iron-plate";
        const line8_item = swapped ? "iron-plate" : "copper-cable";
        const preferred_item = mirrored ? line8_item : line7_item;
        const config = await loadConfigFromFile(path.join(fixture, "config.json"));
        configAtSpeed(config, speed);
        const original = fs.readFileSync(path.join(fixture, "scaffold.scaffold"), "utf8").trim();
        const decoded = JSON.parse(zlib.inflateSync(Buffer.from(original.slice(1), "base64")).toString());
        if (swapped) {
            const changed = [];
            for (const entity of decoded.blueprint.entities) {
                for (const filter of entity.infinity_settings?.filters ?? []) {
                    expect(["iron-plate", "copper-cable"]).toContain(filter.name);
                    filter.name = filter.name === "iron-plate" ? "copper-cable" : "iron-plate";
                    changed.push(entity.entity_number);
                }
            }
            expect(changed).toEqual([1, 5, 6, 10]);
            config.belts[0].lanes.reverse();
        }
        const blocked_drain = name.endsWith("blocked-drain");
        const output_priority = name.startsWith("no-priority") ? "none" : "right";
        if (output_priority === "none") {
            const splitter = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 12);
            delete splitter.output_priority;
        }
        if (blocked_drain) {
            const drain = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 20);
            expect(drain).toMatchObject({name: "turbo-loader", type: "input"});
            decoded.blueprint.entities = decoded.blueprint.entities.filter((e: {entity_number: number}) => e.entity_number !== 20);
        }
        const input = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 14);
        expect(input).toMatchObject({name: "stack-inserter", direction: 12, position: {x: -71.5, y: 414.5}});
        if (mirrored) input.mirror = true;
        // Preserve the physical fixture and hold only the target during natural supply warm-up.
        input.control_behavior = {circuit_enabled: true,
            circuit_condition: {first_signal: {type: "virtual", name: "signal-Z"}, comparator: "<", constant: 0}};
        decoded.blueprint.entities.push({entity_number: 22, name: "constant-combinator", position: {x: -72.5, y: 416.5}});
        decoded.blueprint.wires = [[14, 1, 22, 1]];
        const blueprint = blueprintAtSpeed("0" + zlib.deflateSync(Buffer.from(JSON.stringify(decoded))).toString("base64"), speed);
        const lua = composeProbeSource(path.join(fixture, "probe.lua"), {mirrored, blockedDrain: blocked_drain, outputPriority: output_priority, beltPrefix: speed.prefix});
        if (!replay) fs.writeFileSync(path.join(scratch, "blueprint.txt"), blueprint + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "config.json"), JSON.stringify(config, null, 2) + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "probe.generated.lua"), lua);
        const result = replay ? {recording: JSON.parse(fs.readFileSync(path.join(scratch, "recording.json"), "utf8")) as Awaited<ReturnType<typeof recordInFactorio>>["recording"]} : await recordInFactorio({factorio: factorio!, save: save!, config, blueprint, lua,
            out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"),
            ticks: 60, warmup_ticks: 1200, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 180, log() {},
        });
        const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/splitter-pickup.json"), "utf8")) as {
            initial: {lines: Line[]; downstream: Line[]}; samples: Sample[];
        };
        expect(report.initial).toMatchObject({splitter_name: `${speed.prefix}splitter`, splitter_direction: 4,
            drain_present: !blocked_drain, output_priority, input_priority: "none", inserter_direction: 12, mirrored, use_filters: false,
            recipe: { name: "electronic-circuit", quality: 'normal' as const }, crafting_speed: 5, machine_active: true});
        expect(report.initial).not.toHaveProperty("filter");
        if (speed.name !== "turbo") {
            expect(report.samples).toHaveLength(60);
            verifySplitterSpeedReport(report, fixture, scratch, `${speed.name}/${name}`, result.recording.config, `${speed.prefix}splitter`);
            return;
        }
        expect(report.samples).toHaveLength(60);
        expect(report.initial.lines.map(l => l.length)).toEqual([179 / 256, 179 / 256, 179 / 256, 179 / 256, 0.5, 0.5, 0.5, 0.5]);
        expect(stacks(report.initial.lines[6]).map(s => [s.at, s.item, s.count])).toEqual([[0, line7_item, 4], [0.25, line7_item, 4]]);
        expect(stacks(report.initial.lines[7]).map(s => [s.at, s.item, s.count])).toEqual([[0, line8_item, 4], [0.25, line8_item, 4]]);
        const first_full = report.samples.find(s => s.held === 16)!;
        expect(first_full.tick).toBe(output_priority === "none" && !blocked_drain ? 7 : 5);
        const first_hand = report.samples.filter(s => s.tick <= first_full.tick);
        expect(first_hand.every(s => JSON.stringify(s.inputs) === "{}" && JSON.stringify(s.output) === "{}" && s.crafting_progress === 0)).toBe(true);
        const untouched_line = mirrored ? 6 : 7;
        expect(first_hand.every(s => JSON.stringify(s.lines[untouched_line]) === JSON.stringify(report.initial.lines[untouched_line]))).toBe(true);
        const grabs = first_hand.filter((s, i) => s.held > (first_hand[i - 1]?.held ?? 0));
        expect(grabs.map(s => s.held_item)).toEqual(Array(4).fill(preferred_item));
        const counts = grabs.map(s => s.held);
        expect(counts).toEqual([4, 8, 12, 16]);
        expect(ordinaryBeltHand(config, false, preferred_item)).toEqual(counts);
        expect(ordinaryBeltHand(config, true, preferred_item)).toEqual(counts);
        // Trace the previous observation's location, not a claim that an inserter reaches an input line.
        // The splitter may route a stack and the inserter may consume it between adjacent samples.
        const prior_lines = grabs.map(grab => {
            const previous = report.samples.find(s => s.tick === grab.tick - 1)!;
            // Account for draining north-output stacks as transfers, not pickups.
            const present = new Set([...grab.lines, ...grab.downstream].flatMap(l => stacks(l).map(s => s.id)));
            const lost = previous.lines.flatMap((line, index) => stacks(line)
                .filter(s => !present.has(s.id)).map(stack => ({line: index + 1, stack})));
            expect(lost).toHaveLength(1);
            expect(lost[0].stack).toMatchObject({item: preferred_item, count: 4});
            return lost[0].line;
        });
        expect(prior_lines).toEqual(mirrored ? [8, 2, 8, 2] : [7, 1, 7, 1]);
        const hands: {item: string; ticks: number[]}[] = [];
        for (const [index, sample] of report.samples.entries()) {
            const before = report.samples[index - 1]?.held ?? 0;
            if (sample.held > before) {
                expect(sample.held - before).toBe(4);
                if (before === 0) hands.push({item: sample.held_item!, ticks: []});
                expect(sample.held_item).toBe(hands.at(-1)!.item);
                hands.at(-1)!.ticks.push(sample.tick);
            }
        }
        const expected_items = output_priority === "none" && !blocked_drain ? ["iron-plate", "copper-cable", "copper-cable", "iron-plate", "copper-cable"]
            : blocked_drain ? ["iron-plate", "copper-cable", "copper-cable", "copper-cable", "iron-plate", "copper-cable"]
            : swapped && !mirrored ? ["copper-cable", "copper-cable", "copper-cable", "iron-plate"]
            : ["iron-plate", "copper-cable", "copper-cable", "copper-cable", "iron-plate"];
        expect(hands.map(h => h.item)).toEqual(expected_items);
        if (output_priority === "none" && !blocked_drain) {
            expect(hands.map(h => h.ticks)).toEqual([[2, 3, 4, 7], [15, 16, 17, 21], [29, 30, 33, 37],
                [45, 46, 47, 51], [59, 60]]);
            const waiting = stacks(report.samples[3].lines[0]).find(s => s.at === 19 / 256)!;
            expect(waiting).toMatchObject({item: "iron-plate", count: 4});
            expect(stacks(report.samples[4].lines[4])).toContainEqual({...waiting, at: 0.25});
        } else expect(hands.map(h => h.ticks.map(tick => tick - h.ticks[0]))).toEqual(blocked_drain
            ? Array(6).fill([0, 1, 2, 3]) : [[0, 1, 2, 3], ...Array(expected_items.length - 1).fill([0, 1, 2, 4])]);
        if (blocked_drain) {
            expect(hands.map(h => h.ticks)).toEqual([[2, 3, 4, 5], [13, 14, 15, 16], [24, 25, 26, 27],
                [35, 36, 37, 38], [46, 47, 48, 49], [57, 58, 59, 60]]);
            expect(report.samples[0].lines).toEqual(report.initial.lines);
            for (const sample of report.samples) {
                expect(sample.lines.slice(4, 6)).toEqual(report.initial.lines.slice(4, 6));
                expect(sample.downstream).toEqual(report.initial.downstream);
            }
        }
        const second_hand = report.samples.filter(s => s.tick >= hands[1].ticks[0] && s.tick <= hands[1].ticks.at(-1)!).map(s => s.held);
        expect(second_hand).toEqual(blocked_drain ? [4, 8, 12, 16] : output_priority === "none"
            ? [4, 8, 12, 12, 12, 12, 16] : [4, 8, 12, 12, 16]);
        // Ordinary saturated one-tile supply predicts a faster isolated cable hand even at the same tick.
        // This documents the current unsupported geometry, rather than changing the engine to fit one case.
        for (const backed_up of [false, true]) {
            const predicted = ordinaryBeltHand(config, backed_up, "copper-cable", hands[1].ticks[0]);
            expect(predicted).toEqual([4, 8, 12, 16]);
            if (!blocked_drain) expect(predicted).not.toEqual(second_hand);
            else expect(predicted).toEqual(second_hand.slice(0, 4));
        }
        const capture_index = result.recording.config.inserters.findIndex(i => i.source.type === "belt" && i.sink.type === "machine");
        expect(capture_index).toBeGreaterThanOrEqual(0);
        const captured = result.recording.config.inserters[capture_index];
        expect(captured.source).toMatchObject({pickup_capture: {
            status: "unsupported", reason: "splitter", entity_type: "splitter", entity_name: "turbo-splitter",
        }});
        expect(captured.source).not.toHaveProperty("pickup_length");
        expect(captured.source).not.toHaveProperty("near_lane");
        expect(result.recording.config.pickup_warnings).toContainEqual({inserter_id: capture_index + 1, reason: "splitter"});
    } finally { if (!retained) fs.rmSync(scratch, {recursive: true, force: true}); }
}, 240_000);
