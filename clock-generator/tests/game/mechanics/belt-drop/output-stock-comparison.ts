import { itemRef as fixtureItem } from '../../../../src/data/item-ref';
import { expect } from "vitest";
import { askCorePart, type PartHand, type PartStep } from "../../../core/core-part";

export interface OutputClip {
    name: string; speed: "normal" | "fast" | "express" | "turbo"; stack_size: 1 | 2 | 3 | 4;
    frames: [held: number, source: number, positions: number[]][];
    seed?: {tick: number; positions: number[]};
}

const speeds = { normal: 15, fast: 30, express: 45, turbo: 60 } as const;
const INSERTER = "inserter:1", CHEST = "chest:1";

export function compareOutputStock(clip: OutputClip) {
    const config = {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 }, machines: [],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 1, item_filter: fixtureItem("iron-plate") }],
        belts: [{ id: 1, type: clip.speed === "normal" ? "transport-belt" : `${clip.speed}-transport-belt`,
            lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: clip.stack_size }, { ingredient: null, stack_size: clip.stack_size }] }],
        inserters: [{ id: 1, source: { id: 1, type: "chest" }, sink: { id: 1, type: "belt" }, stack_size: 16 }],
    };
    const control = (enabled: boolean): PartStep => ({ control: { inserter: INSERTER, enabled, looks_ahead: false, game_clock: false } });
    const steps: PartStep[] = [
        control(false),
        { update: { inserter: INSERTER } },
        { container_set: { container: CHEST, item: { name: "iron-plate", quality: "normal" }, quantity: 32 } },
        control(true),
    ];
    const first = steps.length;
    clip.frames.forEach((_, index) => {
        const at = index + 1;
        steps.push({ tick: {} }, { hand: { inserter: INSERTER } }, { container: { container: CHEST, item: { name: "iron-plate", quality: "normal" } } }, { drop_traffic: { inserter: INSERTER, tick: at } });
        if (clip.seed?.tick === at) {
            steps.push({ seed_drop: { inserter: INSERTER, tick: at, positions: clip.seed.positions, spot_ticks: 128 / (speeds[clip.speed] / 15 * 8) } });
        }
    });
    const { answers } = askCorePart(config, steps);
    const differences: { tick: number; field: string; expected: number | readonly number[]; actual: number | readonly number[] }[] = [];
    let k = first;
    clip.frames.forEach(([held, remaining, positions], index) => {
        const at = index + 1;
        expect(answers[k], "the tick the world stands at").toBe(at);
        // the lane's packets front first, as LaneTraffic.snapshot sorts them (the core keeps them in the order placed)
        const hand = answers[k + 1] as PartHand, source = answers[k + 2] as number, stock = [...answers[k + 3] as number[]].sort((a, b) => b - a);
        k += clip.seed?.tick === at ? 5 : 4;
        if (hand.quantity !== held) differences.push({ tick: at, field: "held", expected: held, actual: hand.quantity });
        if (source !== remaining) differences.push({ tick: at, field: "source", expected: remaining, actual: source });
        if (JSON.stringify(stock) !== JSON.stringify(positions)) differences.push({ tick: at, field: "stock", expected: positions, actual: stock });
    });
    return differences;
}

interface Packet {id: number; at: number; count: number; item: string}
interface NativeSample {held: number; source: number; pieces: {lines: {stacks: Packet[] | Record<string, never>}[]}[]}
export interface OutputReport {
    initial: {stack_size: OutputClip["stack_size"]}; samples: NativeSample[];
    seed?: {tick: number; state: NativeSample};
}
/** Retain observed packet positions, including native insert_at's actual coordinate rather than its requested one. */
export function outputClip(report: OutputReport, speed: OutputClip["speed"], name: string): OutputClip {
    const positions = (sample: NativeSample) => sample.pieces[0].lines.flatMap(line =>
        Object.values(line.stacks).map(stack => 256 - Math.round(stack.at * 256))).sort((a, b) => b - a);
    return {name, speed, stack_size: report.initial.stack_size,
        frames: report.samples.map(sample => [sample.held, sample.source, positions(sample)]),
        ...(report.seed && {seed: {tick: report.seed.tick, positions: positions(report.seed.state)}})};
}
