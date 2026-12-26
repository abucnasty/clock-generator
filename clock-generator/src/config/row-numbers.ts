/**
 * Every part of a build that names a machine, an inserter, a belt, a chest or a drill by its number, and how it follows when
 * the rows get new numbers: the page removes and moves rows with it, and the conversion of repeated copies keeps one copy
 * with it. A part that names rows by number belongs here. Type imports and splitter-feeds.ts only, for the light entry.
 */
import type { FluidTopology } from "./fluid-topology";
import type { OutputLines } from "./output-lines";
import type { ResearchBlock } from "./research-block";
import type { SplitterFeed } from "./schema-entities";
import { remapSplitterFeeds } from "./splitter-feeds";

type RowKind = "machines" | "inserters" | "belts" | "chests" | "drills";
/** The new number of the row that had this one; undefined where the row is gone */
type NewNumberOf = (kind: RowKind, id: number) => number | undefined;
interface End { type: "machine" | "belt" | "chest"; id: number }
interface NumberedBuild {
    machines: readonly { result_target?: End }[];
    inserters: readonly { source: End & { splitter_feeds?: SplitterFeed[] }; sink: End }[];
    drills?: { configs: readonly { target: End }[] };
    output_lines?: OutputLines;
    research?: ResearchBlock;
    fluid_topology?: FluidTopology;
}

/** No row has number 0: a reference to it is one not chosen, which the form shows empty and the generator rejects */
const UNSET_ID = 0;
const LIST_OF = { machine: "machines", belt: "belts", chest: "chests" } as const;

function followedId(end: End, numberOf: NewNumberOf): number {
    return end.id === UNSET_ID ? UNSET_ID : numberOf(LIST_OF[end.type], end.id) ?? UNSET_ID;
}

function followEnd<E extends End>(end: E, numberOf: NewNumberOf): E {
    const id = followedId(end, numberOf);
    if (id === end.id) return end;
    // an unset end has no lane
    return id === UNSET_ID ? { type: end.type, id } as E : { ...end, id };
}

/** The base keeps the entries of the rows that stay */
export function followResearch(block: ResearchBlock, numberOf: NewNumberOf): ResearchBlock {
    const follow = <T extends { id: number }>(kind: RowKind, rows: readonly T[]): T[] => rows.flatMap(row => {
        const id = numberOf(kind, row.id);
        return id === undefined ? [] : [{ ...row, id }];
    });
    const { base } = block;
    return { ...block, base: {
        ...base,
        machines: follow("machines", base.machines),
        drills: follow("drills", base.drills),
        silos: follow("chests", base.silos),
        inserters: follow("inserters", base.inserters),
        belts: follow("belts", base.belts),
    } };
}

/**
 * The drops and fallbacks of the inserters that stay, on the same lines. Undefined where the rest is no section a config can
 * state: its last drop or fallback went, or a line ends on a belt that went.
 */
export function followOutputLines(section: OutputLines, dropOf: (inserter: number, copy: number) => { inserter: number; copy: number } | undefined,
    beltOf: (belt: number) => number | undefined): OutputLines | undefined {
    const follow = <T extends { inserter: number; copy: number }>(rows: readonly T[]): T[] => rows.flatMap(row => {
        const next = dropOf(row.inserter, row.copy);
        return next === undefined ? [] : [{ ...row, ...next }];
    });
    const fallbacks = follow(section.fallbacks);
    if (!("lines" in section)) return fallbacks.length === 0 ? undefined : { ...section, fallbacks };
    const drops = follow(section.drops);
    if (drops.length + fallbacks.length === 0 && section.drops.length + section.fallbacks.length > 0) return undefined;
    const terminal_lanes = section.terminal_lanes.flatMap(lane => {
        const belt = beltOf(lane.belt);
        return belt === undefined ? [] : [{ ...lane, belt }];
    });
    return terminal_lanes.length < section.terminal_lanes.length ? undefined : { ...section, drops, terminal_lanes, fallbacks };
}

/**
 * The build with each reference on the row it named before. The rows have their new numbers already. What named a row that is
 * gone goes; an end of an inserter, a drill or a machine's results is unset. The fluid connections hold only as a whole, so
 * they keep a machine that is gone as unset, which fits no machine: the build is then read without them.
 * A conversion gives `outputLines`, as it keeps the drops of the copies it leaves out.
 */
export function followRowNumbers<T extends NumberedBuild>(build: T, numberOf: NewNumberOf,
    outputLines: (section: OutputLines) => OutputLines | undefined = section => followOutputLines(section, (id, copy) => {
        const inserter = numberOf("inserters", id);
        return inserter === undefined ? undefined : { inserter, copy };
    }, id => numberOf("belts", id))): T {
    const next: NumberedBuild = {
        ...build,
        // a machine that places its results itself names where they go
        machines: build.machines.map(row => row.result_target === undefined ? row : { ...row, result_target: followEnd(row.result_target, numberOf) }),
        inserters: build.inserters.map(row => ({
            ...row, source: remapSplitterFeeds(followEnd(row.source, numberOf), numberOf), sink: followEnd(row.sink, numberOf),
        })),
        // a drill keeps its margin or drop position while its target is unset
        ...(build.drills && { drills: { ...build.drills,
            configs: build.drills.configs.map(row => ({ ...row, target: { ...row.target, id: followedId(row.target, numberOf) } })) } }),
        ...(build.research && { research: followResearch(build.research, numberOf) }),
        ...(build.fluid_topology && { fluid_topology: { ...build.fluid_topology,
            machines: build.fluid_topology.machines.map(row => ({ ...row, machine_id: numberOf("machines", row.machine_id) ?? UNSET_ID })) } }),
    };
    if (build.output_lines !== undefined) {
        const output_lines = outputLines(build.output_lines);
        if (output_lines === undefined) delete next.output_lines;
        else next.output_lines = output_lines;
    }
    return next as T;
}
