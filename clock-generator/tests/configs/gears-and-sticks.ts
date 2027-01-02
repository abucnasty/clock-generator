import fs from "fs";
import { config_paths } from "../../src/config/config-paths";
import type { SetpointRate } from "../../src/config/setpoint-rate";

interface Place { type: string; id: number }
export interface Setpoint { item: { name: string; quality: string }; items_per_second: SetpointRate }
export interface TwoProductBuild {
    setpoints: Setpoint[];
    copies: number;
    machines: { id: number; crafting_speed: number }[];
    belts: { id: number; lanes: object[] }[];
    chests: object[];
    inserters: { id: number; source: Place; sink: Place; stack_size: number }[];
}

export const twoProductBuild = (file: string): TwoProductBuild => JSON.parse(fs.readFileSync(file, "utf8"));
export const reversed = <T extends { setpoints: Setpoint[] }>(raw: T): T => ({ ...raw, setpoints: [...raw.setpoints].reverse() });

/** Where the sticks of both machines leave the build */
export const STICK_OUTPUTS = ["one lane", "both lanes of a belt", "one chest", "a belt for each machine", "two belts, each filled by both machines"] as const;

/**
 * The direct sample of gears and sticks with a second machine for the sticks, `speed` times as fast as the first, which
 * makes at most 5 a second. Machines 2 and 3 make the sticks.
 */
export function gearsAndSticksOfTwoMachines(output: (typeof STICK_OUTPUTS)[number], speed: number, gears: SetpointRate, sticks: SetpointRate): TwoProductBuild {
    const base = twoProductBuild(config_paths.IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT);
    const row = <T extends { id: number }>(rows: T[], id: number): T => rows.find(it => it.id === id)!;
    const [machine, feeder, outlet, belt] = [row(base.machines, 2), row(base.inserters, 3), row(base.inserters, 4), row(base.belts, 1)];
    const [gear_lane, stick_lane] = belt.lanes;
    const place = (key: string): Place => ({ type: key.split(" ")[0], id: Number(key.split(" ")[1]) });
    const arm = (id: number, source: string, sink: string) => ({ ...outlet, id, source: place(source), sink: place(sink) });
    const beltOf = (id: number, ...lanes: object[]) => ({ ...belt, id, lanes });
    const empty = { ingredient: null, stack_size: 4 };
    // with one slot, the chest is so soon full that the sticks get no stable clock as the only setpoint either
    const chest = { id: 9, type: "buffer-chest", storage_size: 4, item_filter: base.setpoints[1].item };
    const { belts = base.belts, chests = base.chests, arms }: { belts?: TwoProductBuild["belts"]; chests?: object[]; arms: ReturnType<typeof arm>[] } = {
        "one lane": { arms: [arm(4, "machine 2", "belt 1"), arm(5, "machine 3", "belt 1")] },
        "both lanes of a belt": { belts: [beltOf(1, gear_lane, empty), beltOf(2, stick_lane, stick_lane)], arms: [arm(4, "machine 2", "belt 2"), arm(5, "machine 3", "belt 2")] },
        "one chest": { chests: [...base.chests, chest], arms: [arm(4, "machine 2", "chest 9"), arm(5, "machine 3", "chest 9"), arm(7, "chest 9", "belt 1")] },
        "a belt for each machine": { belts: [belt, beltOf(2, empty, stick_lane)], arms: [arm(4, "machine 2", "belt 1"), arm(5, "machine 3", "belt 2")] },
        "two belts, each filled by both machines": { belts: [belt, beltOf(2, empty, stick_lane)],
            arms: [arm(4, "machine 2", "belt 1"), arm(5, "machine 3", "belt 1"), arm(7, "machine 2", "belt 2"), arm(8, "machine 3", "belt 2")] },
    }[output];
    return {
        ...base, belts, chests,
        setpoints: [{ ...base.setpoints[0], items_per_second: gears }, { ...base.setpoints[1], items_per_second: sticks }],
        machines: [...base.machines, { ...machine, id: 3, crafting_speed: machine.crafting_speed * speed }],
        inserters: [...base.inserters.filter(it => it !== outlet), { ...feeder, id: 6, sink: place("machine 3") }, ...arms],
    };
}
