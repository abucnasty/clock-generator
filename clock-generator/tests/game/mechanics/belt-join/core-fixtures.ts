import path from "path";
import { SIDE_LOAD_POINT } from "../../../../src/entities/belt/join/join-rules";
import { JoinCopy, layoutOf } from "./cases";
import type { PckCopy } from "./pck-cases";
import { dropLinesOf, KeptCopy } from "./recording";

/**
 * The kept copies written for the Rust core's replay (clock-generator-core, world/belts/output_belt.rs), which reads them
 * without Node: one zstd-compressed JSON file per kept copy in core-fixtures/ (`<name>.json.zst`, compressed as
 * recordings/ is), written only by core-fixtures.test.ts (see its header).
 *
 * A fixture holds the copy's layout as `layoutOf` gives it, with its splitter's priorities and each side load's point
 * (join-rules.ts `SIDE_LOAD_POINT`, null where the hood shuts the lane), its put-ons and end changes from recordings/, and
 * the game's rows: for each tick, every stack as a line's index into `lines` and its position, flat and sorted by line
 * and position. The rows are one tick to a line of the text.
 */
export const CORE_FIXTURES_DIR = path.join(__dirname, "core-fixtures");

export function coreFixtureText(copy: JoinCopy | PckCopy, kept: KeptCopy): string {
    if ("tier" in copy && copy.tier !== "turbo") throw new Error(`${copy.name}: use the parameterized tier replay`);
    const layout = layoutOf(copy);
    const index = new Map(layout.lines.map((line, i) => [line.id, i]));
    const at = (line: string): number => {
        const i = index.get(line);
        if (i === undefined) throw new Error(`${copy.name}: line ${line} is not in the layout`);
        return i;
    };
    const rows = kept.rows.map(stacks => stacks.map(([line, position]): [number, number] => [at(kept.lines[line][0]), position])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]).flat());
    const lines = layout.lines.map(line => ({ id: line.id, length: line.length, feeds: line.feeds ?? null, end: line.end ?? null }));
    const outputLines = "graphReplay" in copy && copy.graphReplay ? {
        copies: 1, lines, splitters: [], fallbacks: [],
        side_loads: (layout.side_loads ?? []).map(load => ({
            sender: load.sender, receiver: load.receiver, side: load.lane, onto: load.entity,
        })),
        drops: copy.inserters.map((arm, i) => ({ inserter: i + 1, copy: 1, line: arm.dropLine, spot: 128 })),
        terminal_lanes: lines.filter(line => line.end === "loader").map(line => {
            const lane = Number(line.id.split("/")[1]);
            return { line: line.id, belt: 1, lane, physical: lane };
        }),
    } : undefined;
    const head = {
        name: kept.name,
        factorio: kept.factorio,
        belt_stack_size: kept.belt_stack_size,
        lines,
        ...("tier" in copy && { drop_lines: dropLinesOf(copy), ticks: kept.rows.length - 1 }),
        ...(outputLines && { output_lines: outputLines }),
        side_loads: (layout.side_loads ?? []).map(load => ({ ...load, point: SIDE_LOAD_POINT[load.entity][load.lane] })),
        splitters: layout.splitters ?? [],
        put_ons: kept.put_ons.map(([t, line, position, time]) => { at(line); return [t, line, position, time ? "after-movement" : "before-movement"]; }),
        ends: kept.ends.map(([t, line, end]) => { at(line); return [t, line, end]; }),
    };
    const fields = Object.entries(head).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    return `{\n${fields.join(",\n")},\n"rows": [\n${rows.map(row => JSON.stringify(row)).join(",\n")}\n]\n}\n`;
}
