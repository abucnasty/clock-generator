import type { Config } from "../../src/config";
import { parseConfig } from "../../src/config/loader";

/**
 * Two copies of one copper cable assembler, each dropping onto a buffer line of its own that side-loads a main line to one
 * loader: the full hands of both copies can meet at the same phase, so the core reports an output swing limit (12 hands
 * through, a wait of 6 ticks, 12 ticks a swing) and the generation runs its output wait passes.
 */
export async function isolatedPair(): Promise<Config> {
    return parseConfig(JSON.stringify({
        setpoint: { item: { name: "copper-cable", quality: "normal" }, copies: 2, items_per_second: 60, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, prototype: "assembling-machine-3", recipe: { name: "copper-cable", quality: 'normal' as const }, crafting_speed: 7.5, productivity: 0, position: { x: 0, y: 0 } }],
        chests: [{ id: 1, type: "infinity-chest", position: { x: 0, y: -3 },
            item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }] }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }] }],
        inserters: [
            { id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16, position: { x: 0, y: -2 },
                overrides: { enable_control: { mode: "ALWAYS" } }, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { id: 2, prototype: "stack-inserter", quality: "legendary", stack_size: 16, position: { x: 0, y: 2 },
                overrides: { enable_control: { mode: "ALWAYS" } }, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
        ],
        output_lines: {
            copies: 2,
            lines: [
                { id: "upstream buffer", length: 256 },
                { id: "downstream buffer", length: 256 },
                { id: "upstream main", length: 256, feeds: "downstream main" },
                { id: "downstream main", length: 1024, feeds: "loader" },
                { id: "loader", length: 128, end: "loader" },
            ],
            side_loads: [
                { sender: "upstream buffer", receiver: "upstream main", side: "downstream", onto: "belt" },
                { sender: "downstream buffer", receiver: "downstream main", side: "downstream", onto: "belt" },
            ],
            splitters: [],
            drops: [
                { copy: 1, inserter: 2, entity: null, line: "upstream buffer", spot: 128 },
                { copy: 2, inserter: 2, entity: null, line: "downstream buffer", spot: 128 },
            ],
            terminal_lanes: [{ belt: 1, lane: 1, physical: 1, line: "loader" }],
            fallbacks: [],
        },
    }));
}

