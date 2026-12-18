import { askCorePart, type PartStep } from "../../../core/core-part";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import {expect, test} from "vitest";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {game_fixture_paths} from "../../helpers/fixture-paths";
import {composeProbeSource} from "../../helpers/probe-source";
import {BELT_SPEEDS, blueprintAtSpeed, configAtSpeed} from "../../helpers/belt-speed-fixtures";
import {verifySplitterSpeedReport} from "./splitter-speed-research";
import { readCommittedJson } from "../../../committed-data.cjs";

interface Stack {id: number; at: number; count: number; item: string}
interface Line {length: number; stacks: Stack[] | Record<string, never>}
interface Sample {
    tick: number; held: number; held_item?: string; lines: Line[]; downstream: Line[];
    inputs: {name: string; count: number}[] | Record<string, never>;
}
interface Hand {item: string; ticks: number[]}
const stacks = (line: Line): Stack[] => Object.values(line.stacks);

for (const speed of BELT_SPEEDS) for (const variant of [
    {name: "left-priority", priority: "left", mirrored: false, reflected: false, southInput: false, filter: undefined},
    {name: "filter-cable", priority: "right", mirrored: false, reflected: false, southInput: false, filter: "copper-cable"},
    {name: "filter-iron", priority: "right", mirrored: false, reflected: false, southInput: false, filter: "iron-plate"},
    {name: "south-input", priority: "right", mirrored: false, reflected: false, southInput: true, filter: undefined},
    {name: "north-port", priority: "left", mirrored: false, reflected: true, southInput: false, filter: undefined},
    {name: "north-port-mirrored", priority: "left", mirrored: true, reflected: true, southInput: false, filter: undefined},
]) test(`${speed.name} splitter routing: ${variant.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const replay = process.env.SPLITTER_REPLAY_DIR;
    context.skip(!replay && (!factorio || !save || !fs.existsSync(save)), "Factorio harness is not configured");
    const retained = replay ?? process.env.SPLITTER_ROUTING_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, speed.name, variant.name) : fs.mkdtempSync(path.join(os.tmpdir(), "splitter-routing-"));
    if (!replay && retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SPLITTER_ROUTING_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        const fixture = game_fixture_paths.SPLITTER;
        const config = await loadConfigFromFile(path.join(fixture, "config.json"));
        configAtSpeed(config, speed);
        const original = fs.readFileSync(path.join(fixture, "scaffold.scaffold"), "utf8").trim();
        const decoded = JSON.parse(zlib.inflateSync(Buffer.from(original.slice(1), "base64")).toString());
        for (const entity of decoded.blueprint.entities) {
            if (variant.southInput && entity.entity_number <= 11) entity.position.y += 1;
            if (variant.reflected) {
                entity.position.y = 828 - entity.position.y;
                if ((entity.direction ?? 0) === 0) entity.direction = 8;
                else if (entity.direction === 8) entity.direction = 0;
            }
        }
        const splitter = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 12);
        splitter.output_priority = variant.priority;
        if (variant.filter) splitter.filter = variant.filter;
        const input = decoded.blueprint.entities.find((e: {entity_number: number}) => e.entity_number === 14);
        input.mirror = variant.mirrored;
        input.control_behavior = {circuit_enabled: true,
            circuit_condition: {first_signal: {type: "virtual", name: "signal-Z"}, comparator: "<", constant: 0}};
        decoded.blueprint.entities.push({entity_number: 22, name: "constant-combinator", position: {x: -72.5, y: variant.reflected ? 411.5 : 416.5}});
        decoded.blueprint.wires = [[14, 1, 22, 1]];
        const blueprint = blueprintAtSpeed("0" + zlib.deflateSync(Buffer.from(JSON.stringify(decoded))).toString("base64"), speed);
        const lua = composeProbeSource(path.join(fixture, "probe.lua"), {...variant, outputPriority: variant.priority, beltPrefix: speed.prefix});
        if (!replay) fs.writeFileSync(path.join(scratch, "blueprint.txt"), blueprint + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "config.json"), JSON.stringify(config, null, 2) + "\n");
        if (!replay) fs.writeFileSync(path.join(scratch, "probe.generated.lua"), lua);
        const result = replay ? {recording: JSON.parse(fs.readFileSync(path.join(scratch, "recording.json"), "utf8")) as Awaited<ReturnType<typeof recordInFactorio>>["recording"]} : await recordInFactorio({factorio: factorio!, save: save!, config, blueprint, lua,
            out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"),
            ticks: 60, warmup_ticks: 1200, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 180, log() {},
        });
        const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/splitter-pickup.json"), "utf8")) as {
            initial: {lines: Line[]; output_priority: string; filter?: {name: string; quality: string; comparator: string}; mirrored: boolean}; samples: Sample[];
        };
        expect(report.initial).toMatchObject({splitter_name: `${speed.prefix}splitter`, splitter_direction: 4,
            output_priority: variant.priority, input_priority: "none", mirrored: variant.mirrored,
            inserter_direction: 12, use_filters: false, drain_present: true,
            recipe: { name: "electronic-circuit", quality: 'normal' as const }, crafting_speed: 5, machine_active: true});
        if (variant.filter) expect(report.initial.filter).toEqual({name: variant.filter, quality: "normal", comparator: "="});
        else expect(report.initial.filter).toBeUndefined();
        if (speed.name !== "turbo") {
            expect(report.samples).toHaveLength(60);
            verifySplitterSpeedReport(report, fixture, scratch, `${speed.name}/${variant.name}`, result.recording.config, `${speed.prefix}splitter`);
            return;
        }
        expect(report.samples).toHaveLength(60);
        const hands: Hand[] = [];
        for (const [index, sample] of report.samples.entries()) {
            const before = report.samples[index - 1]?.held ?? 0;
            if (sample.held > before) {
                expect(sample.held - before).toBe(4);
                if (before === 0) hands.push({item: sample.held_item!, ticks: []});
                expect(sample.held_item).toBe(hands.at(-1)!.item);
                hands.at(-1)!.ticks.push(sample.tick);
            }
        }
        const expectations = readCommittedJson<any>(path.join(fixture, "routing-expectations.json.zst"));
        expect(hands).toEqual(expectations[variant.name].hands);
        const initial_stock = report.initial.lines.map(line => stacks(line).map(s => ({item: s.item, count: s.count, at: s.at})));
        expect(initial_stock).toEqual(expectations[variant.name].initial_stock);
        if (hands.length) {
            const first = hands[0];
            const trace = first.ticks.map(tick => {
                const sample = report.samples[tick - 1], previous = report.samples[tick - 2];
                const present = new Set([...sample.lines, ...sample.downstream].flatMap(l => stacks(l).map(s => s.id)));
                const lost = previous.lines.flatMap((line, index) => stacks(line)
                    .filter(s => !present.has(s.id)).map(stack => ({line: index + 1, stack})));
                expect(lost).toHaveLength(1);
                expect(lost[0].stack).toMatchObject({item: first.item, count: 4});
                return lost[0].line;
            });
            expect(trace).toEqual(expectations[variant.name].first_trace);
        } else expect(report.samples.every(s => s.held === 0)).toBe(true);
        if (variant.filter) {
            const machine = `machine:${config.machines[0].id}`;
            const final = report.samples.at(-1)!;
            const steps: PartStep[] = Object.values(final.inputs).map(item => ({set: {machine, item: { name: item.name, quality: "normal" as const }, quantity: item.count}}));
            const {answers} = askCorePart(config, [...steps, {blocked: {machine, item: { name: variant.filter, quality: "normal" }}}]);
            expect(answers.at(-1)).toBe(true);
            expect(final.held).toBe(0);
            expect(final.lines.slice(6).flatMap(stacks).some(s => s.item === variant.filter)).toBe(true);
        }
        const index = result.recording.config.inserters.findIndex(i => i.source.type === "belt" && i.sink.type === "machine");
        expect(index).toBeGreaterThanOrEqual(0);
        expect(result.recording.config.pickup_warnings).toContainEqual({inserter_id: index + 1, reason: "splitter"});
        expect(result.recording.config.inserters[index].source).not.toHaveProperty("pickup_length");
        expect(result.recording.config.inserters[index].source).not.toHaveProperty("near_lane");
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 240_000);
