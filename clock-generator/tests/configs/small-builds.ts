import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../src/config/loader";
import type { Config } from "../../src/config/schema";

// Small builds on which one step of the generation shows: most are builds whose selected clock the tightening of its windows
// (`tighten-verified-clock.ts`) narrows, each in its own way. The rates and hands are chosen for that, not taken from a build in the game.

const ref = (name: string) => ({ name, quality: "normal" });
const stock = (id: number, name: string) => ({ id, type: "infinity-chest", item_filter: [{ item_name: ref(name), request_count: 200 }] });
const sink = (id: number) => ({ id, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true });

/**
 * The electronic circuit sample with a chest at its front (`ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END`), its output inserter with a hand of
 * 8 items. The windows with no wake-up do not recover from a stop between two hands of cable, so tightening keeps 7.5 a minute.
 */
export async function circuitWithSmallOutputHand(): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END));
    for (const inserter of config.inserters) if (inserter.source.type === "machine") inserter.stack_size = 8;
    return config;
}

/**
 * Three machines of the processing unit 80 sample in a line: foundry 8 casts copper cable, assembler 5 makes electronic circuits and
 * assembler 4 advanced circuits, 20 a second, into a chest that removes all (inserter 31). Iron plate (inserter 30) and plastic
 * (inserter 1) come from infinity chests. Two groups of one window go from machine to machine, so tightening also tries late openings, and
 * they find the clock with fewer wake-ups.
 */
export async function advancedCircuitLine(): Promise<Config> {
    const sample = structuredClone(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT));
    const kept = [4, 5, 8];
    // 14 and 15: the second and third inserter with cable for assembler 5; 16: the circuits that leave on a belt
    const left_out = [14, 15, 16];
    const inserters = sample.inserters.filter(it => !left_out.includes(it.id!)
        && [it.source, it.sink].every(end => end.type !== "machine" || kept.includes(end.id)));
    const like = sample.inserters.find(it => it.id === 11)!;
    const arm = (id: number, source: object, to: object) => ({ ...like, id, source, sink: to, position: undefined, direction: undefined });
    return parseConfig(JSON.stringify({
        ...sample,
        setpoint: { item: ref("advanced-circuit"), items_per_second: 20, copies: 1 },
        machines: sample.machines.filter(machine => kept.includes(machine.id)),
        inserters: [
            ...inserters.map(it => it.id === 1 ? { ...it, source: { type: "chest", id: 3 } } : it),
            arm(30, { type: "chest", id: 1 }, { type: "machine", id: 5 }),
            arm(31, { type: "machine", id: 4 }, { type: "chest", id: 2 }),
        ],
        belts: [],
        chests: [stock(1, "iron-plate"), sink(2), stock(3, "plastic-bar")],
    }));
}

/** The same build with another number of copies, each at the rate of one copy as before. */
export function withCopies(config: Config, copies: number): Config {
    const changed = structuredClone(config);
    changed.setpoint = { ...config.setpoint, items_per_second: Number(config.setpoint.items_per_second) / (config.setpoint.copies ?? 1) * copies, copies };
    if (copies === 1) delete changed.setpoint.copy_offset;
    return changed;
}

/** One of the seven copies of the utility science 120 sample: one of its swing counts is start-dependent. */
export const oneUtilityScienceCopy = async (): Promise<Config> => withCopies(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120), 1);
