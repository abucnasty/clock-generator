/**
 * What planning reads of a config's output lines before a run: the graph only for the drops the core's preflight finds
 * eligible for it. A stated section is not a graph that runs: a `{ fallbacks }` section, a section the preflight refuses
 * (copies other than the lines hold, among others), and a config with no core to ask give no planned lines, and every
 * site plans as it did before the lines. A run's own statuses (`output_lines.statuses` of its answer) are read where a
 * site has the run: the preflight only says what may install.
 */
import { pushTo } from "../common/group-by";
import { outputLineDropKey, outputLineOf, type OutputLine, type OutputLineDrop } from "../entities/belt/join/output-line";
import { configForSimulator } from "../crafting/plan/core-config";
import { encodeCorpus } from "../crafting/plan/run-corpus";
import type { Config } from "./schema";

/** The word the preflight gives one drop */
export type OutputLinesEligible = "graph" | "hand" | "fallback" | "legacy";

/** One drop of the preflight, by the effective inserter id and the copy (from 1) */
export interface DropEligibility {
    inserter: number;
    copy: number;
    eligible: OutputLinesEligible;
    rule?: string;
    reason?: string;
}

/** The core's preflight of a config's text (the add-on's and the WASM session's `outputLinesPreflight`) */
export type OutputLinesPreflight = (config_text: string) => string;

let preflight: OutputLinesPreflight | undefined;
let registrations = 0;
let asked = new WeakMap<object, readonly DropEligibility[] | null>();

/** Where the core is loaded, its preflight: planning reads the lines only with one */
export function registerOutputLinesPreflight(next: OutputLinesPreflight | undefined): void {
    preflight = next;
    registrations++;
    asked = new WeakMap();
}

/** Changes with every registration: what the preflight answered before it can differ from what it answers now */
export const outputLinesPreflightRegistrations = (): number => registrations;

const graphOf = (config: Pick<Config, "output_lines">) =>
    config.output_lines !== undefined && "drops" in config.output_lines && config.output_lines.drops.length > 0 ? config.output_lines : null;

/**
 * The preflight of a config: each drop's eligible status, from the config alone. Null where the config states no line
 * with a drop, where no core is registered, or where the core refuses the config.
 */
export function outputLinesEligibilityOf(config: Config): readonly DropEligibility[] | null {
    if (graphOf(config) === null || preflight === undefined) return null;
    const known = asked.get(config);
    if (known !== undefined) return known;
    let found: readonly DropEligibility[] | null = null;
    try {
        const answer = JSON.parse(preflight(encodeCorpus(configForSimulator(config)).text));
        if (answer?.ok === true && Array.isArray(answer.preflight)) found = answer.preflight as DropEligibility[];
    } catch {
        found = null;
    }
    asked.set(config, found);
    return found;
}

/** The output lines a site plans by: those of the drops the preflight finds eligible */
export interface PlannedOutputLines {
    /** What the site read: the core's preflight of the config, before any run */
    evidence: "preflight";
    line: OutputLine;
    /** The eligible drops, by inserter, then copy */
    drops: readonly OutputLineDrop[];
    /** The inserters each of whose drops is eligible: legacy planning leaves them out, and plans every other inserter as before */
    inserters: ReadonlySet<number>;
}

/**
 * The output lines of a config as planning reads them before a run, or null where no drop is eligible for them: then
 * every site plans as it did before the lines (all-fallback pastes included).
 */
export function plannedOutputLinesOf(config: Config, eligibility: readonly DropEligibility[] | null = outputLinesEligibilityOf(config)): PlannedOutputLines | null {
    if (eligibility === null || graphOf(config) === null) return null;
    const graph = new Set(eligibility.filter(it => it.eligible === "graph").map(it => outputLineDropKey(it.inserter, it.copy)));
    if (graph.size === 0) return null;
    const line = outputLineOf(config)!;
    const drops = [...line.drops.values()].filter(drop => graph.has(outputLineDropKey(drop.inserter, drop.copy)));
    if (drops.length === 0) return null;
    const all = [...line.drops.values()];
    const inserters = new Set([...new Set(drops.map(drop => drop.inserter))].filter(id =>
        all.filter(drop => drop.inserter === id).every(drop => graph.has(outputLineDropKey(drop.inserter, drop.copy)))
        && eligibility.filter(it => it.inserter === id).every(it => it.eligible === "graph")));
    return { evidence: "preflight", line, drops, inserters };
}

/**
 * The lines with an end that each eligible drop's stacks can reach, by `outputLineDropKey`: in line, by a side load from
 * its sender to its receiver, and through a splitter from an input to both outputs on the same lane (a splitter of any
 * priority can send a stack to either output, join-model.ts). Each end once.
 */
export function endsOfDrops(planned: Pick<PlannedOutputLines, "line" | "drops">): Map<string, string[]> {
    const { layout } = planned.line;
    const next = new Map<string, string[]>();
    const add = (from: string, to: string) => pushTo(next, from, to);
    for (const line of layout.lines) if (line.feeds !== undefined) add(line.id, line.feeds);
    for (const load of layout.side_loads ?? []) add(load.sender, load.receiver);
    for (const splitter of layout.splitters ?? []) {
        for (const lane of [0, 1]) {
            for (const side of ["left", "right"] as const) {
                add(splitter.inputs[side][lane], splitter.outputs.left[lane]);
                add(splitter.inputs[side][lane], splitter.outputs.right[lane]);
            }
        }
    }
    const ended = new Set(layout.lines.filter(line => line.end !== undefined).map(line => line.id));
    const reached = new Map<string, string[]>();
    for (const drop of planned.drops) {
        const seen = new Set<string>([drop.line]);
        const queue = [drop.line];
        while (queue.length > 0) {
            for (const to of next.get(queue.shift()!) ?? []) {
                if (seen.has(to)) continue;
                seen.add(to);
                queue.push(to);
            }
        }
        reached.set(outputLineDropKey(drop.inserter, drop.copy), [...seen].filter(id => ended.has(id)).sort());
    }
    return reached;
}
