import type { BeltLane, OutputBeltGeometry } from "../../../config/output-belt";
import type { JoinLayout, JoinLine, SideLoad, SplitterSide } from "./join-model";
import { dropSpotOn, LOADER_LINE_LENGTH, ReceivingEntity, TILE_MIDDLE, UNDERGROUND_END_LINE_LENGTH } from "./join-rules";

/**
 * The output belt of a config as the lines of the join model (join-model.ts): the lines of the derived geometry
 * (config/output-belt.ts, `outputBeltGeometry`), with three things the geometry leaves to the model:
 * - **A side load onto an underground entrance** lands on the entrance's own line, which is the upstream half of its
 *   tile. The geometry's line ends with that tile and also holds the belts before it, back to the place before. Its last
 *   half tile (UNDERGROUND_END_LINE_LENGTH) is cut off as the tunnel's line, so that the rest ends where the entrance's own
 *   half does. The side-load point 60 is measured from there. Without the cut a side-loaded stack would skip half a tile (the
 *   automation science 240 build's lane change takes 414 ticks to the splitter in the game and with the cut, 410 without
 *   it). The recordings `entrance-free-1` and `entrance-free-2` have the entrance after five belts.
 * - **The infinite end** is a loader: a line of LOADER_LINE_LENGTH with the end "loader" after the stretch's last tile, on
 *   each lane. A blockage shuts it.
 * - **The splitter's input lines** are the splitter's inputs in the model, not lines that feed its outputs.
 * An underground exit's line is the downstream half of its tile, so the geometry's lines that end at an exit's tile need
 * no cut; the line of a lone exit at a stretch's start is that half alone (128, the recording of the build shows it so).
 * Each lane of a sender goes onto the receiving lane from the downstream or the upstream side; the model shuts a lane that
 * an underground end's hood shuts.
 */

/** Where a copy's output inserter puts its stacks down on its drop tile, as the distance to the downstream end of the line */
export interface OutputBeltDropSpot {
    line: string;
    /** In 1/256 tile, from the end of the line: on a straight belt beside the inserter the middle of the drop tile, else the spot of `dropSpotOn` */
    spot: number;
}

export interface OutputBeltJoin {
    layout: JoinLayout;
    /** Each copy's drop spot, by the copy's number in the section (from 1) */
    drops: ReadonlyMap<number, OutputBeltDropSpot>;
    /** The infinite end's loader lines, one a lane */
    infinite_end_lines: readonly string[];
}

const LANES: readonly BeltLane[] = ["left", "right"];
const ENTITY: Record<"side-straight" | "side-entrance" | "side-exit", ReceivingEntity> = {
    "side-straight": "belt", "side-entrance": "underground-entrance", "side-exit": "underground-exit",
};

/** The join model's layout of an output belt, from its derived geometry (see the module's description) */
export function outputBeltJoinOf(geometry: OutputBeltGeometry): OutputBeltJoin {
    const lines = new Map<string, JoinLine & { lane: BeltLane }>();
    for (const line of geometry.lines) {
        if (line.feeds.length > 1 && !line.name.startsWith("the splitter's")) throw new Error(`line ${line.name} feeds ${line.feeds.length} lines`);
        lines.set(line.name, { id: line.name, length: line.length, lane: line.lane, ...(line.feeds.length === 1 && { feeds: line.feeds[0] }) });
    }
    const line = (id: string | undefined) => {
        const found = id === undefined ? undefined : lines.get(id);
        if (found === undefined) throw new Error(`the output belt has no line ${id}`);
        return found;
    };
    /** The line of one lane of a stretch, and the other lane's line on the same belts */
    const bothLanes = (id: string) => [line(id), line(id.replace(/ (left|right) lane:/, (_, lane) => ` ${lane === "left" ? "right" : "left"} lane:`))];

    const side_loads: SideLoad[] = [];
    for (const load of geometry.side_loads) {
        const entity = ENTITY[load.layout];
        const receiver = line(load.receiver_line);
        if (entity === "underground-entrance") {
            // the downstream half of the entrance's tile, the last of its line, is the tunnel's, on each lane
            for (const tile of bothLanes(receiver.id)) {
                const half = { id: `${tile.id} (its tunnel half)`, length: UNDERGROUND_END_LINE_LENGTH, lane: tile.lane,
                    ...(tile.feeds !== undefined && { feeds: tile.feeds }) };
                lines.set(half.id, half);
                tile.length -= UNDERGROUND_END_LINE_LENGTH;
                tile.feeds = half.id;
                tile.entrance = "own half";
            }
        }
        for (const sender_lane of LANES) {
            const sender = line(load.sender_lines?.[sender_lane]);
            delete sender.feeds;
            side_loads.push({ sender: sender.id, receiver: receiver.id, lane: sender_lane === load.lane ? "downstream" : "upstream", entity });
        }
    }

    const infinite_end_lines: string[] = [];
    const several_ends = geometry.infinite_ends.length > 1;
    for (const end of geometry.infinite_ends) {
        for (const lane of LANES) {
            const last = line(end.lines?.[lane]);
            // each group of stretches has an infinite end of its own: its loader is named by the stretch it ends
            const id = several_ends ? `the infinite end's loader of stretch ${end.stretch}, ${lane} lane` : `the infinite end's loader, ${lane} lane`;
            const loader = { id, length: LOADER_LINE_LENGTH, lane, end: "loader" as const };
            lines.set(loader.id, loader);
            last.feeds = loader.id;
            infinite_end_lines.push(loader.id);
        }
    }

    const splitter = geometry.splitter;
    const pair = (kind: "input" | "output", side: SplitterSide): [string, string] =>
        [`the splitter's ${side} ${kind}, left lane`, `the splitter's ${side} ${kind}, right lane`];
    if (splitter !== undefined) {
        for (const side of LANES) for (const id of pair("input", side)) delete line(id).feeds;
    }

    const drops = new Map<number, OutputBeltDropSpot>();
    for (const load of geometry.side_loads) {
        if (!("side_belt_of_copy" in load.sender)) continue;
        const number = load.sender.side_belt_of_copy;
        // the number's own side belt: that of its entry in `side_belts`, else `side_belt`
        const side_belt = geometry.side_belts.find(each => each.number === number) ?? geometry.side_belt;
        if (side_belt === undefined) continue;
        const sender = line(load.sender_lines?.[side_belt.lane]);
        // the drop tile is the side belt's first tile: its spot is the rest of the line after it, and the spot from the downstream end of
        // the tile's lane, its middle on a straight belt
        const spot = side_belt.drop_tile === undefined ? TILE_MIDDLE : dropSpotOn(side_belt.drop_tile, side_belt.lane);
        drops.set(load.sender.side_belt_of_copy, { line: sender.id, spot: sender.length - side_belt.drop_tile_end + spot });
    }
    // a drop onto a straight belt from beside it lands about the tile's middle; onto another drop tile, about its drop spot there
    for (const drop of geometry.drops) {
        drops.set(drop.copy, { line: line(drop.line).id, spot: drop.drop_tile === undefined ? TILE_MIDDLE : dropSpotOn(drop.drop_tile, drop.lane) });
        if (drop.drop_tile !== undefined && "underground" in drop.drop_tile && drop.drop_tile.underground === "entrance") {
            for (const tile of bothLanes(drop.line!)) tile.entrance ??= "whole tile";
        }
    }

    return {
        layout: {
            lines: [...lines.values()].map(({ lane: _lane, ...rest }) => rest),
            side_loads,
            ...(splitter !== undefined && { splitters: [{ inputs: { left: pair("input", "left"), right: pair("input", "right") },
                outputs: { left: pair("output", "left"), right: pair("output", "right") },
                input_priority: splitter.input_priority, output_priority: splitter.output_priority }] }),
            drops: [...drops.values()],
        },
        drops,
        infinite_end_lines,
    };
}
