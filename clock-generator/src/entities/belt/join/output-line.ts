import { itemLabel } from "../../../data/item-ref";
import { sameItem } from "../../../data/item-ref";
import { type ItemRef } from "../../../data/item-ref";
import { copySpacingOf, type OutputBelt, outputBeltGeometry } from "../../../config/output-belt";
import { decodeOutputLines, type OutputLines, type OutputLinesFallback, type OutputLinesTerminalLane } from "../../../config/output-lines";
import type { JoinLayout } from "./join-model";
import { outputBeltJoinOf } from "./output-belt-join";

/**
 * The output line of a config, from either of its sections: `output_lines` (what the import reads from the blueprint) or
 * `output_belt` (written by hand). Both give the join model's layout, the drop of each output inserter of each copy on it,
 * and the loader lines where the items leave it. Nothing here changes the run of either section.
 *
 * For `output_belt`, the section's numbers are mapped to inserters and copies: where a copy has k output inserters, number
 * (c - 1) k + j is the j-th of them (in the config's order) of copy c. The output inserters are those that drop the
 * setpoint's item onto a belt that carries it, as the run of the section takes them.
 */

/** Where an inserter of one copy puts its stacks down: the line, and the spot in 1/256 tile from the line's end */
export interface OutputLineDrop {
    /** The effective inserter id: `id`, else its place in `inserters` from 1 */
    inserter: number;
    /** From 1 */
    copy: number;
    /** The inserter's entity number in the blueprint; null for a drop of `output_belt` */
    entity: number | null;
    line: string;
    spot: number;
}

export interface OutputLine {
    layout: JoinLayout;
    /** By `outputLineDropKey(inserter, copy)`, in the order of inserter, then copy */
    drops: ReadonlyMap<string, OutputLineDrop>;
    /** The lines that end at a loader, in the layout's order: where the items leave the output line */
    end_lines: readonly string[];
    /** The copies the drops are of */
    copies: number;
    /** The config belt and lane of each line with an end; none for `output_belt` */
    terminal_lanes: readonly OutputLinesTerminalLane[];
    /** The inserters whose drops the import could not put on the lines; none for `output_belt` */
    fallbacks: readonly OutputLinesFallback[];
}

/** The key of an inserter's drop in one copy */
export const outputLineDropKey = (inserter: number, copy: number): string => `${inserter}/${copy}`;

/** What the accessor reads of a config */
export interface OutputLineConfig {
    setpoint: { item: ItemRef; copies: number; copy_offset?: { x: number; y: number } };
    inserters: readonly { id?: number; sink: { type: string; id: number } }[];
    belts: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[];
    output_belt?: OutputBelt;
    output_lines?: OutputLines;
}

/**
 * The effective ids of the output inserters of one copy, in the config's order: those that drop the setpoint's item onto
 * a belt that carries it (the core's `output_inserters_of`, build/output_belt.rs)
 */
export function outputInserterIdsOf(config: Pick<OutputLineConfig, "setpoint" | "inserters" | "belts">): number[] {
    const item = config.setpoint.item;
    return config.inserters.flatMap((inserter, at) => inserter.sink.type === "belt" && config.belts.some(belt =>
        belt.id === inserter.sink.id && belt.lanes.some(lane => sameItem(lane.ingredient, item))) ? [inserter.id ?? at + 1] : []);
}

/**
 * The belts of a stated output belt (`output_belt`) that the simulator cannot run: those that the output inserters it names drop
 * onto. Empty where it can run the output belt, or none is stated. It runs turbo belts with stacks of 4 only, and the run of the
 * copies refuses any other (the core's `put_output_belt`, build/output_belt.rs). A number above the inserters of all the copies
 * names none: the core refuses it for that.
 */
export function outputBeltsNotRun(config: Pick<OutputLineConfig, "setpoint" | "inserters" | "output_belt">
    & { belts: readonly { id: number; type: string; lanes: readonly { ingredient: ItemRef | null; stack_size: number }[] }[] }): ReadonlySet<number> {
    const outputs = outputInserterIdsOf(config);
    const numbers = (config.output_belt?.stretches ?? []).flatMap(stretch => stretch.points)
        .flatMap(({ drop, side_load }) => drop !== undefined ? [drop] : Array.isArray(side_load) ? side_load : []);
    const named = new Set(numbers.filter(number => number <= outputs.length * Math.ceil(config.setpoint.copies)).map(number => outputs[(number - 1) % outputs.length]));
    const belts = new Set(config.inserters.flatMap((inserter, at) => named.has(inserter.id ?? at + 1) ? [inserter.sink.id] : []));
    const runs = config.belts.every(belt => !belts.has(belt.id) || (belt.type === "turbo-transport-belt" && belt.lanes.every(lane => lane.stack_size === 4)));
    return runs ? new Set() : belts;
}

const byInserterThenCopy = (drops: OutputLineDrop[]) => new Map([...drops]
    .sort((a, b) => a.inserter - b.inserter || a.copy - b.copy)
    .map(drop => [outputLineDropKey(drop.inserter, drop.copy), drop]));

/** The output line of a config, or null where it states neither `output_lines` nor `output_belt` */
export function outputLineOf(config: OutputLineConfig): OutputLine | null {
    if (config.output_lines !== undefined) {
        const graph = decodeOutputLines(config.output_lines);
        return {
            layout: {
                lines: graph.lines.map(({ id, length, feeds, end }) => ({ id, length, ...(feeds !== undefined && { feeds }), ...(end !== undefined && { end }) })),
                side_loads: graph.side_loads.map(load => ({ sender: load.sender, receiver: load.receiver, lane: load.side, entity: load.onto })),
                splitters: graph.splitters.map(splitter => ({ inputs: splitter.inputs, outputs: splitter.outputs,
                    input_priority: splitter.input_priority, output_priority: splitter.output_priority })),
                drops: graph.drops.map(({ line, spot }) => ({ line, spot })),
            },
            drops: byInserterThenCopy(graph.drops.map(drop => ({ ...drop }))),
            end_lines: graph.lines.filter(line => line.end === "loader").map(line => line.id),
            copies: graph.copies,
            terminal_lanes: graph.terminal_lanes,
            fallbacks: graph.fallbacks,
        };
    }
    if (config.output_belt === undefined) return null;
    const join = outputBeltJoinOf(outputBeltGeometry(config.output_belt, copySpacingOf(config.setpoint.copy_offset) ?? 0));
    const outputs = outputInserterIdsOf(config);
    if (outputs.length === 0) {
        throw new Error(`The output belt needs an output inserter that drops ${itemLabel(config.setpoint.item)} onto a belt; the config has none`);
    }
    const k = outputs.length;
    const drops = [...join.drops].map(([number, drop]): OutputLineDrop => ({
        inserter: outputs[(number - 1) % k], copy: Math.floor((number - 1) / k) + 1, entity: null, line: drop.line, spot: drop.spot,
    }));
    return {
        layout: join.layout,
        drops: byInserterThenCopy(drops),
        end_lines: join.infinite_end_lines,
        copies: config.setpoint.copies,
        terminal_lanes: [],
        fallbacks: [],
    };
}

/** An output line in the words of `output_lines`, without its terminal lanes and fallbacks, and with its loader lines: what two front ends are compared by */
export interface OutputLineForm {
    lines: { id: string; length: number; feeds?: string; end?: "loader" | "shut" }[];
    side_loads: { sender: string; receiver: string; side: "downstream" | "upstream"; onto: "belt" | "underground-exit" | "underground-entrance" }[];
    splitters: NonNullable<JoinLayout["splitters"]>;
    drops: OutputLineDrop[];
    copies: number;
    end_lines: string[];
}

/** The output line written in the words of `output_lines` (the layout's `lane` and `entity` of a side load are its `side` and `onto`) */
export function outputLineFormOf(line: OutputLine): OutputLineForm {
    return {
        lines: line.layout.lines.map(({ id, length, feeds, end }) => ({ id, length, ...(feeds !== undefined && { feeds }), ...(end !== undefined && { end }) })),
        side_loads: (line.layout.side_loads ?? []).map(load => ({ sender: load.sender, receiver: load.receiver, side: load.lane, onto: load.entity })),
        splitters: line.layout.splitters ?? [],
        drops: [...line.drops.values()],
        copies: line.copies,
        end_lines: [...line.end_lines],
    };
}
