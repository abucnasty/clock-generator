import { z } from "zod";
import { BETWEEN_FIELDS } from "./between-fields";
import { OUTPUT_LINE_FALLBACK_CAUSES } from "./output-line-advisories";
import { strictObject } from "./zod-issues";
import { SIDE_LOAD_POINT } from "../entities/belt/join/join-rules";

/**
 * The output lines of a build: the belt lines from its output inserters to where the items leave the build, as the
 * import reads them from the blueprint. A config states them in `output_lines`; the import writes the section, and no
 * hand config writes it (a hand config states `output_belt`). A config states one of the two sections, never both.
 *
 * The section is the join model's layout (entities/belt/join/join-model.ts, `JoinLayout`) written out as data, with each
 * output inserter's drop on it:
 * - A **line** is one transport line of one belt entity, with the game's length in 1/256 tile. Its id is any unique
 *   string; the import writes `<entity number>/<transport line index>` and states the entity and the line.
 * - A line goes on in one way: it **feeds** the next line in-line, it is the **sender** of a side load, it is a
 *   **splitter's input**, or it has an **end** (`shut`, a dead end; `loader`, a loader that takes the items off).
 * - **The merge order.** The model takes the order of the senders onto one receiving line from the order of `lines`. So
 *   each receiver's `side_loads` list its senders in the order of `lines`. The import writes `lines` by entity number
 *   and line, its loader drains after them, and the senders of each receiver upstream first; this file checks only that
 *   `side_loads` agree with `lines`.
 * - A **drop** is where an inserter of the config puts its stacks down on a line: by the inserter's id and its copy.
 * - A **terminal lane** names the config belt and lane that each line with an end stands for. Where the import has no belt
 *   row or no lane for a line with an end, the lines joined to it are not written: their drops are fallbacks.
 * - A **fallback** is an inserter and copy that the import could not put on the lines, with the rule that stopped it.
 *   A paste whose every drop falls back is written as `{ fallbacks }` alone.
 */

/** The rules a fallback names: why the import did not put an inserter's drop on the output lines */
export const OUTPUT_LINE_FALLBACK_RULES = [
    "drop-no-rule",
    "loader-end-not-modelled",
    "splitter-priority-none",
    "splitter-several",
    "splitter-filtered",
    "belt-not-modelled",
    "pickup-from-line",
    "other-feed",
    "cycle-no-end",
    "graph-refused",
    "runtime-refused",
] as const;

const SIDES = ["downstream", "upstream"] as const;
const ONTO = ["belt", "underground-exit", "underground-entrance"] as const;
const PRIORITIES = ["left", "right", "none"] as const;

const lineId = (what: string) => z.string().min(1).describe(what);
const lanePair = (what: string) => z.tuple([lineId("The line of lane 1."), lineId("The line of lane 2.")]).describe(what);

const LineSchema = strictObject({
    id: lineId("The id of the line. The import writes `<entity number>/<transport line index>`; a drain it adds is `drain/<entity number>/<transport line index>`."),
    length: z.number().int().positive().describe("The length of the line, in 1/256 tile, as the game has it: 256 for a straight belt."),
    feeds: lineId("The line that this line feeds in-line.").optional(),
    end: z.enum(["shut", "loader"]).optional().describe("The end of the line: shut (a dead end, which holds the items) "
        + "or loader (a loader that takes the items off the belt)."),
    entity: z.number().int().positive().optional().describe("The entity number of the belt piece in the blueprint."),
    line: z.number().int().positive().optional().describe("The index of the transport line on that belt piece."),
});

const SideLoadSchema = strictObject({
    sender: lineId("The last line of the sender lane."),
    receiver: lineId("The line of the receiving lane that the sender lane goes onto."),
    side: z.enum(SIDES).describe("The side of the receiving belt that the sender lane comes from: downstream or upstream."),
    onto: z.enum(ONTO).describe("The belt entity of the receiving lane: belt, underground-exit or underground-entrance."),
});

const SplitterSchema = strictObject({
    inputs: strictObject({ left: lanePair("The left input."), right: lanePair("The right input.") }).describe("The input lines of the splitter."),
    outputs: strictObject({ left: lanePair("The left output."), right: lanePair("The right output.") }).describe("The output lines of the splitter."),
    input_priority: z.enum(PRIORITIES).describe("The input priority, as it is set in the game: left, right or none."),
    output_priority: z.enum(PRIORITIES).describe("The output priority, as it is set in the game: left, right or none."),
});

const DropSchema = strictObject({
    inserter: z.number().int().positive().describe("The id of the inserter in the config (its place in `inserters`, from 1, where it has no id)."),
    copy: z.number().int().positive().describe("The copy of the inserter, from 1."),
    entity: z.number().int().positive().nullable().describe("The entity number of the inserter in the blueprint, or null."),
    line: lineId("The line that the inserter drops on."),
    spot: z.number().int().nonnegative().describe("Where the inserter puts its stacks down, in 1/256 tile from the end of the line."),
});

const TerminalLaneSchema = strictObject({
    line: lineId("A line with an end."),
    belt: z.number().int().positive().describe("The id of the config belt that the line is a lane of."),
    lane: z.number().int().positive().describe("The entry of that belt's `lanes`, from 1, whose item the line carries."),
    physical: z.literal([1, 2]).describe("The transport line of the belt, 1 or 2."),
});

const FallbackSchema = strictObject({
    inserter: z.number().int().positive().describe("The id of the inserter in the config."),
    copy: z.number().int().positive().describe("The copy of the inserter, from 1."),
    entity: z.number().int().positive().nullable().describe("The entity number of the inserter in the blueprint, or null."),
    rule: z.enum(OUTPUT_LINE_FALLBACK_RULES).describe("Why the drop is not on the output lines."),
    reason: z.string().describe("The words of the note."),
    cause: z.enum(OUTPUT_LINE_FALLBACK_CAUSES).optional().describe("The specific cause where more than one shares a rule."),
});

const GraphSchema = strictObject({
    lines: z.array(LineSchema).describe("The lines, each one transport line of one belt entity."),
    side_loads: z.array(SideLoadSchema).describe("The side loads: a sender lane that goes onto a receiving lane from the side."),
    splitters: z.array(SplitterSchema).describe("The splitters, by their lines."),
    drops: z.array(DropSchema).describe("Where each output inserter of each copy drops onto the lines."),
    terminal_lanes: z.array(TerminalLaneSchema).describe("The config belt and lane of each line with an end."),
    copies: z.number().int().positive().describe("The copies that the lines hold."),
    fallbacks: z.array(FallbackSchema).describe("The inserters whose drops are not on the lines, each with its rule."),
});

const FallbacksOnlySchema = strictObject({
    fallbacks: z.array(FallbackSchema).describe("The inserters whose drops are not on the lines, each with its rule."),
});

/** The `output_lines` section of a config */
export const OutputLinesSchema = z.union([GraphSchema, FallbacksOnlySchema]);

export type OutputLines = z.infer<typeof OutputLinesSchema>;
/** The section as the run reads it: a `{ fallbacks }` section is one copy with no line */
export type OutputLinesGraph = z.infer<typeof GraphSchema>;
export type OutputLinesLine = OutputLinesGraph["lines"][number];
export type OutputLinesSideLoad = OutputLinesGraph["side_loads"][number];
export type OutputLinesSplitter = OutputLinesGraph["splitters"][number];
export type OutputLinesDrop = OutputLinesGraph["drops"][number];
export type OutputLinesTerminalLane = OutputLinesGraph["terminal_lanes"][number];
export type OutputLinesFallback = OutputLinesGraph["fallbacks"][number];

/** The lines joined to each line, by feed, side load, splitter and drain: each line's component, named by one of its lines */
export function outputLineComponents(graph: Pick<OutputLinesGraph, "lines" | "side_loads" | "splitters">): (id: string) => string {
    const parent = new Map(graph.lines.map(line => [line.id, line.id]));
    const root = (id: string): string => {
        let at = id;
        while (parent.get(at) !== undefined && parent.get(at) !== at) at = parent.get(at)!;
        return at;
    };
    const join = (a: string, b: string) => { if (parent.has(a) && parent.has(b)) parent.set(root(a), root(b)); };
    for (const line of graph.lines) {
        if (line.feeds !== undefined) join(line.id, line.feeds);
        // Import names a loader drain after the line it drains.
        if (line.id.startsWith("drain/")) join(line.id, line.id.slice("drain/".length));
    }
    for (const load of graph.side_loads) join(load.sender, load.receiver);
    for (const splitter of graph.splitters) {
        const ids = [...splitter.inputs.left, ...splitter.inputs.right, ...splitter.outputs.left, ...splitter.outputs.right];
        for (const id of ids) join(ids[0], id);
    }
    return root;
}

/** The section as the run reads it: a `{ fallbacks }` section is one copy with no line, no drop and no end */
export function decodeOutputLines(section: OutputLines): OutputLinesGraph {
    if ("lines" in section) return section;
    return { lines: [], side_loads: [], splitters: [], drops: [], terminal_lanes: [], copies: 1, fallbacks: section.fallbacks };
}

export interface OutputLinesProblem {
    /** Below `output_lines` */
    path: (string | number)[];
    message: string;
    /** The mark of a rule between fields (`BETWEEN_FIELDS`); without it the problem is one field's shape */
    params?: typeof BETWEEN_FIELDS.params;
}

/** What the checks read of the rest of the config */
export interface OutputLinesContext {
    inserters: readonly { id?: number; sink: { type: string; id: number } }[];
    belts: readonly { id: number; lanes: readonly unknown[] }[];
}

const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
const positiveWhole = (value: unknown): value is number => whole(value) && value > 0;
const quoted = (id: string) => `"${id}"`;
const listed = (ids: string[]) => ids.map(quoted).join(", ");

/** Whether a side load's sender lane lands: the hood of an underground end shuts the other lane, which then stands at its line's end */
export const sideLoadLands = (load: Pick<OutputLinesSideLoad, "side" | "onto">): boolean => SIDE_LOAD_POINT[load.onto][load.side] !== null;

/**
 * Everything in an `output_lines` section that the run cannot take or that names nothing, each with the words that name
 * the line, the drop or the record. An empty list is a section the join model can read (a splitter with no priority is
 * read here and refused by the run).
 */
export function outputLinesProblems(section: OutputLines, config: OutputLinesContext): OutputLinesProblem[] {
    const problems: OutputLinesProblem[] = [];
    const problem = (path: (string | number)[], message: string) => problems.push({ path, message });
    const between = (path: (string | number)[], message: string) => problems.push({ ...BETWEEN_FIELDS, path, message });

    if (!("lines" in section)) {
        if (section.fallbacks.length === 0) {
            problem(["fallbacks"], "Output lines of fallbacks alone list no fallback. Write the fallbacks of the inserters whose drops are not on the lines, or leave output_lines out.");
        }
        fallbackProblems(section.fallbacks, [], problem, between);
        return problems;
    }
    const graph = section;
    if (!positiveWhole(graph.copies)) {
        problem(["copies"], `Output lines hold ${graph.copies} copies: state the copies the lines hold as a whole number from 1.`);
    }

    // the lines, by id: the first of a repeated id counts
    const index = new Map<string, number>();
    graph.lines.forEach((line, at) => {
        if (index.has(line.id)) between(["lines", at, "id"], `Output line ${quoted(line.id)} is in the lines twice: give each line an id of its own.`);
        else index.set(line.id, at);
        if (!positiveWhole(line.length)) problem(["lines", at, "length"], `Output line ${quoted(line.id)} has the length ${line.length}: a length is a whole number of 1/256 tile from 1.`);
    });
    const known = (id: string) => index.has(id);
    const lineOf = (id: string) => graph.lines[index.get(id)!];

    // what each line does at its end: feeds, an end, a side load as the sender, a splitter's input
    const exits = new Map<string, string[]>();
    const exit = (id: string, what: string) => { if (known(id)) exits.set(id, [...(exits.get(id) ?? []), what]); };
    graph.lines.forEach((line, at) => {
        if (line.feeds !== undefined && !known(line.feeds)) {
            between(["lines", at, "feeds"], `Output line ${quoted(line.id)} feeds ${quoted(line.feeds)}, which is not in the lines.`);
        }
        if (line.feeds !== undefined && line.end !== undefined) {
            between(["lines", at], `Output line ${quoted(line.id)} has an end (${line.end}) and feeds ${quoted(line.feeds)}: a line with an end feeds no line.`);
        }
        if (line.feeds !== undefined) exit(line.id, "feeds a line");
        if (line.end !== undefined) exit(line.id, "has an end");
    });

    const sent = new Map<string, number>();
    graph.side_loads.forEach((load, at) => {
        for (const role of ["sender", "receiver"] as const) {
            if (!known(load[role])) between(["side_loads", at, role], `A side load names the ${role} ${quoted(load[role])}, which is not in the lines.`);
        }
        if (sent.has(load.sender)) {
            between(["side_loads", at, "sender"], `Output line ${quoted(load.sender)} is the sender of two side loads: a sender lane goes onto one receiving lane.`);
        } else {
            sent.set(load.sender, at);
            exit(load.sender, "is the sender of a side load");
        }
    });
    // each receiver's senders in the order of the lines (the order the model takes them in)
    const senders = new Map<string, string[]>();
    for (const load of graph.side_loads) if (known(load.sender) && known(load.receiver)) senders.set(load.receiver, [...(senders.get(load.receiver) ?? []), load.sender]);
    for (const [receiver, listed_senders] of senders) {
        const ordered = [...listed_senders].sort((a, b) => index.get(a)! - index.get(b)!);
        if (ordered.some((id, at) => id !== listed_senders[at])) {
            between(["side_loads"], `The side loads onto ${quoted(receiver)} list their senders ${listed(listed_senders)}, and the lines hold them as ${listed(ordered)}: `
                + "list the senders of each receiving line in the order of the lines.");
        }
    }

    const sides = ["left", "right"] as const;
    graph.splitters.forEach((splitter, at) => {
        for (const kind of ["inputs", "outputs"] as const) for (const side of sides) splitter[kind][side].forEach((id, lane) => {
            if (!known(id)) between(["splitters", at, kind, side, lane], `Splitter ${at + 1} names the line ${quoted(id)} in its ${side} ${kind === "inputs" ? "input" : "output"}, which is not in the lines.`);
            else if (kind === "inputs") exit(id, "is a splitter's input");
        });
    });

    graph.lines.forEach((line, at) => {
        if (index.get(line.id) !== at) return;
        const ways = exits.get(line.id) ?? [];
        if (ways.length === 0) {
            between(["lines", at], `Output line ${quoted(line.id)} has no way on: it feeds no line, has no end, is no sender of a side load and no splitter's input.`);
        } else if (ways.length > 1 && !(line.feeds !== undefined && line.end !== undefined && ways.length === 2)) {
            between(["lines", at], `Output line ${quoted(line.id)} goes on in ${ways.length} ways: it ${ways.join(" and ")}. A line goes on in one way.`);
        }
    });

    reachabilityProblems(graph, index, between);

    // the drops
    const inserters = new Map(config.inserters.map((inserter, at) => [inserter.id ?? at + 1, inserter]));
    const dropped = new Set<string>();
    graph.drops.forEach((drop, at) => {
        const path = ["drops", at];
        const name = `The drop of inserter ${drop.inserter}, copy ${drop.copy},`;
        const inserter = inserters.get(drop.inserter);
        if (inserter === undefined) between([...path, "inserter"], `${name} names inserter ${drop.inserter}, which is not in the config.`);
        else if (inserter.sink.type !== "belt") between([...path, "inserter"], `${name} names inserter ${drop.inserter}, which drops into a ${inserter.sink.type}, not onto a belt.`);
        const key = `${drop.inserter}/${drop.copy}`;
        if (dropped.has(key)) between(path, `Inserter ${drop.inserter}, copy ${drop.copy}, has two drops on the output lines: state one.`);
        dropped.add(key);
        if (!positiveWhole(drop.copy) || (positiveWhole(graph.copies) && drop.copy > graph.copies)) {
            between([...path, "copy"], `${name} is in copy ${drop.copy}: the lines hold copies 1 to ${graph.copies}.`);
        }
        if (drop.entity !== null && !positiveWhole(drop.entity)) problem([...path, "entity"], `${name} names the entity ${drop.entity}: an entity number is a whole number from 1, or null.`);
        if (!known(drop.line)) {
            between([...path, "line"], `${name} is on ${quoted(drop.line)}, which is not in the lines.`);
        } else {
            const length = lineOf(drop.line).length;
            if (!whole(drop.spot) || drop.spot < 0 || drop.spot > length) {
                between([...path, "spot"], `${name} is at ${drop.spot} on ${quoted(drop.line)}: a spot is a whole number from 0 to the line's length, ${length}.`);
            }
        }
    });

    // the terminal lanes: one for each line with an end, on a lane of a belt of the config
    const terminals = new Set(graph.lines.filter(line => line.end !== undefined).map(line => line.id));
    const stated = new Set<string>();
    const belts = new Map(config.belts.map(belt => [belt.id, belt]));
    graph.terminal_lanes.forEach((entry, at) => {
        const path = ["terminal_lanes", at];
        if (!terminals.has(entry.line)) {
            between([...path, "line"], `A terminal lane names ${quoted(entry.line)}, which is ${known(entry.line) ? "a line with no end" : "not in the lines"}: only a line with an end has a terminal lane.`);
        } else if (stated.has(entry.line)) {
            between([...path, "line"], `Output line ${quoted(entry.line)} has two terminal lanes: state one.`);
        }
        stated.add(entry.line);
        const belt = belts.get(entry.belt);
        if (belt === undefined) between([...path, "belt"], `The terminal lane of ${quoted(entry.line)} is on belt ${entry.belt}, which is not in the config.`);
        else if (!positiveWhole(entry.lane) || entry.lane > belt.lanes.length) {
            between([...path, "lane"], `The terminal lane of ${quoted(entry.line)} is lane ${entry.lane} of belt ${entry.belt}, which has ${belt.lanes.length} lane${belt.lanes.length === 1 ? "" : "s"}.`);
        }
        if (entry.physical !== 1 && entry.physical !== 2) problem([...path, "physical"], `The terminal lane of ${quoted(entry.line)} is on transport line ${entry.physical}: it is 1 or 2.`);
    });
    graph.lines.forEach((line, at) => {
        if (line.end !== undefined && index.get(line.id) === at && !stated.has(line.id)) {
            between(["terminal_lanes"], `Output line ${quoted(line.id)} has an end and no terminal lane: state the config belt and lane it stands for.`);
        }
    });

    fallbackProblems(graph.fallbacks, graph.drops, problem, between);
    return problems;
}

/**
 * The walk of the join model's movement order (join-model.ts `movementOrder`), backward from every end: a line with an end
 * and a sender that the hood stops, then through the lines that feed each line and the senders that land on it, in the
 * order of the lines. A splitter's inputs follow once all four of its outputs are reached. A line reached twice, a loop
 * with no end, and a line reached from no end are refused by name.
 */
function reachabilityProblems(graph: OutputLinesGraph, index: ReadonlyMap<string, number>, between: (path: (string | number)[], message: string) => void): void {
    const ups = new Map<string, string[]>();
    const landers = new Map<string, string[]>();
    const stopped = new Set<string>();
    const sends = new Map<string, string>();
    for (const load of graph.side_loads) {
        if (!index.has(load.sender) || !index.has(load.receiver) || sends.has(load.sender)) continue;
        if (sideLoadLands(load)) sends.set(load.sender, load.receiver);
        else stopped.add(load.sender);
    }
    // the lines before each line and its senders, in the order of the lines
    for (const line of graph.lines) {
        if (line.feeds !== undefined && index.has(line.feeds)) ups.set(line.feeds, [...(ups.get(line.feeds) ?? []), line.id]);
        const receiver = sends.get(line.id);
        if (receiver !== undefined) landers.set(receiver, [...(landers.get(receiver) ?? []), line.id]);
    }
    const seen = new Set<string>();
    const twice = new Set<string>();
    const visit = (id: string) => {
        if (seen.has(id)) {
            if (!twice.has(id)) between(["lines", index.get(id)!], `Output line ${quoted(id)} is reached twice from the ends: the lines have a loop without a splitter, or a line is named twice.`);
            twice.add(id);
            return;
        }
        seen.add(id);
        for (const up of ups.get(id) ?? []) visit(up);
        for (const sender of landers.get(id) ?? []) visit(sender);
    };
    for (const line of graph.lines) if (line.end !== undefined || stopped.has(line.id)) visit(line.id);
    const sides = ["left", "right"] as const;
    let waiting = graph.splitters.filter(splitter => sides.every(side => [...splitter.inputs[side], ...splitter.outputs[side]].every(id => index.has(id))));
    while (waiting.length > 0) {
        const ready = waiting.filter(splitter => sides.every(side => splitter.outputs[side].every(id => seen.has(id))));
        if (ready.length === 0) break;
        for (const splitter of ready) for (const side of sides) for (const id of splitter.inputs[side]) visit(id);
        waiting = waiting.filter(splitter => !ready.includes(splitter));
    }

    // what is left: first the loops among it, then every line no end reaches
    const unreached = graph.lines.filter((line, at) => index.get(line.id) === at && !seen.has(line.id)).map(line => line.id);
    const next = (id: string): string | undefined => {
        const line = graph.lines[index.get(id)!];
        return line.feeds !== undefined && index.has(line.feeds) ? line.feeds : sends.get(id);
    };
    const in_loop = new Set<string>();
    for (const start of unreached) {
        if (in_loop.has(start)) continue;
        const path: string[] = [];
        let id: string | undefined = start;
        while (id !== undefined && !seen.has(id) && !path.includes(id) && !in_loop.has(id)) {
            path.push(id);
            id = next(id);
        }
        if (id !== undefined && path.includes(id)) {
            const loop = path.slice(path.indexOf(id));
            loop.forEach(member => in_loop.add(member));
            between(["lines", index.get(loop[0])!], `Output lines ${listed(loop)} go round in a loop with no end: no end reaches them.`);
        }
    }
    for (const id of unreached) {
        between(["lines", index.get(id)!], `Output line ${quoted(id)} is reached from no end: follow it downstream to a line with an end.`);
    }
}

function fallbackProblems(fallbacks: readonly OutputLinesFallback[], drops: readonly OutputLinesDrop[],
    problem: (path: (string | number)[], message: string) => void, between: typeof problem): void {
    const keys = new Set<string>();
    const dropped = new Set(drops.map(drop => `${drop.inserter}/${drop.copy}`));
    fallbacks.forEach((fallback, at) => {
        const path = ["fallbacks", at];
        const name = `The fallback of inserter ${fallback.inserter}, copy ${fallback.copy},`;
        if (!positiveWhole(fallback.inserter)) problem([...path, "inserter"], `${name} names the inserter ${fallback.inserter}: an inserter id is a whole number from 1.`);
        if (!positiveWhole(fallback.copy)) problem([...path, "copy"], `${name} names the copy ${fallback.copy}: a copy is a whole number from 1.`);
        if (fallback.entity !== null && !positiveWhole(fallback.entity)) problem([...path, "entity"], `${name} names the entity ${fallback.entity}: an entity number is a whole number from 1, or null.`);
        if (!(OUTPUT_LINE_FALLBACK_RULES as readonly string[]).includes(fallback.rule)) {
            problem([...path, "rule"], `${name} names the rule ${quoted(String(fallback.rule))}, which is not one of ${OUTPUT_LINE_FALLBACK_RULES.join(", ")}.`);
        }
        if (typeof fallback.reason !== "string") problem([...path, "reason"], `${name} has no words: its reason is the words of the note.`);
        const key = `${fallback.inserter}/${fallback.copy}`;
        if (keys.has(key)) between(path, `Inserter ${fallback.inserter}, copy ${fallback.copy}, has two fallbacks: state one.`);
        keys.add(key);
        if (dropped.has(key)) between(path, `Inserter ${fallback.inserter}, copy ${fallback.copy}, has a drop on the output lines and a fallback: state one of them.`);
    });
}

/**
 * The section without the belts that have no side load and no splitter: the import reads those only where several drops
 * share them. Undefined where nothing is left.
 */
export function withoutPlainLines(section: OutputLines): OutputLines | undefined {
    if (!('lines' in section)) return section;
    const componentOf = outputLineComponents(section);
    const kept = new Set([...section.side_loads.map(load => load.receiver), ...section.splitters.map(splitter => splitter.inputs.left[0])].map(componentOf));
    // the two lanes of a belt stay together
    for (let size = -1; size !== kept.size;) {
        size = kept.size;
        const entities = new Set(section.lines.filter(line => line.entity !== undefined && kept.has(componentOf(line.id))).map(line => line.entity));
        section.lines.forEach(line => { if (entities.has(line.entity)) kept.add(componentOf(line.id)); });
    }
    const stays = (id: string) => kept.has(componentOf(id));
    if (kept.size === 0) return section.fallbacks.length === 0 ? undefined : { fallbacks: section.fallbacks };
    return { ...section, lines: section.lines.filter(line => stays(line.id)), drops: section.drops.filter(drop => stays(drop.line)),
        terminal_lanes: section.terminal_lanes.filter(lane => stays(lane.line)) };
}
