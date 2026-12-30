import { itemRef, sameItem } from "../data/item-ref";
import { BETWEEN_FIELDS } from "./between-fields";
import { pickupLaneEnds } from "./pickup-capture";
import type { Config } from "./schema";

type Build = Pick<Config, "belts" | "drills" | "inserters"> & { setpoint?: Pick<Config["setpoint"], "copies"> };
type Path = (string | number)[];

/** A rule between the drill's belt target and the other fields of the build */
type Problem = typeof BETWEEN_FIELDS & { path: Path; message: string };

/** The recorded big drill and a pickup on its straight terminal tile. Both positions are tile centres. */
export function drillBeltProblems(config: Build): Problem[] {
    const problems: Problem[] = [];
    const report = (path: Path, message: string) => problems.push({ ...BETWEEN_FIELDS, path, message });
    const sources = new Set<number>();
    config.drills?.configs.forEach((drill, index) => {
        const target = drill.target;
        if (target.type !== "belt") return;
        const at = ["drills", "configs", index];
        if (drill.type !== "big-mining-drill") report([...at, "type"], `${drill.type} cannot feed a belt. Use big-mining-drill.`);
        if (!sameItem(drill.mined_item_name, itemRef("stone"))) report([...at, "mined_item_name"], "A drill that feeds a belt must mine stone.");
        if (drill.speed_bonus !== 0) report([...at, "speed_bonus"], "A drill that feeds a belt needs zero speed bonus.");
        if (drill.productivity !== 0) report([...at, "productivity"], "A drill that feeds a belt needs zero productivity.");
        if (!drill.position) report([...at, "position"], "A drill that feeds a belt needs its position.");
        if (drill.direction !== 0) report([...at, "direction"], "A drill that feeds a belt must face north (0).");
        const overrides = drill.overrides;
        if (overrides && (overrides.extra_window_ticks !== undefined
            || (overrides.enable_control !== undefined && overrides.enable_control.mode !== "ALWAYS"))) {
            report([...at, "overrides"], "A drill that feeds a belt can only use the Always on override.");
        }
        if ((config.setpoint?.copies ?? 1) !== 1) report(["setpoint", "copies"], "A drill that feeds a belt requires one copy.");
        if (sources.has(target.id)) report([...at, "target"], "Only one drill can feed this belt.");
        sources.add(target.id);

        const bi = config.belts.findIndex(belt => belt.id === target.id);
        if (bi === -1) {
            report([...at, "target", "id"], "The drill's target belt must be in the configuration.");
            return;
        }
        const belt = config.belts[bi];
        const belt_path = ["belts", bi];
        if (belt.type !== "turbo-transport-belt") report([...belt_path, "type"], "A drill must feed a turbo-transport-belt.");
        if (belt.flow_direction !== 4) report([...belt_path, "flow_direction"], "The drill's belt must run east (4).");
        const ends = pickupLaneEnds(belt.lanes);
        belt.lanes.forEach((lane, li) => {
            const lane_path = [...belt_path, "lanes", li];
            if (!sameItem(lane.ingredient, li === 0 ? null : itemRef("stone"))) {
                report([...lane_path, "ingredient"], li === 0 ? "The left lane must be empty." : "The right lane must carry stone.");
            }
            if (li === 1 && lane.stack_size !== 4) report([...lane_path, "stack_size"], "The stone lane needs a stack size of 4.");
            if (ends[li] !== "dead_end") report([...lane_path, "lane_end"], "Both lanes must have a dead end.");
            if (li === 1 && lane.supply_rate !== undefined) report([...lane_path, "supply_rate"], "Omit supply_rate on the drill-fed lane.");
            if (lane.underground_entrances?.length) report([...lane_path, "underground_entrances"], "The drill's belt has no underground entrances.");
        });
        const pickups = config.inserters.flatMap((arm, ai) => {
            if (arm.sink.type === "belt" && arm.sink.id === target.id) {
                report(["inserters", ai, "sink"], "Only the drill supplies this belt.");
            }
            return arm.source.type === "belt" && arm.source.id === target.id ? [{ arm, source: arm.source, ai }] : [];
        });
        if (pickups.length !== 1) report([...at, "target", "id"], "The drill's belt needs one pickup beside its terminal tile.");
        for (const { arm, source, ai } of pickups) {
            const arm_path = ["inserters", ai];
            const source_path = [...arm_path, "source"];
            // the import writes a capture for every pickup, and only `supported` says that the layout holds
            if (source.pickup_layout !== "side-straight" || (source.pickup_capture !== undefined && source.pickup_capture.status !== "supported")) {
                report([...source_path, "pickup_layout"], "The drill's belt requires a side-straight pickup.");
            }
            if (source.pickup_length !== 1) report([...source_path, "pickup_length"], "The pickup must reach 1 tile.");
            if (source.near_lane !== 2) report([...source_path, "near_lane"], "The pickup must have lane 2 nearest.");
            if (arm.direction !== 0) report([...arm_path, "direction"], "The pickup must face north (0).");
            if (!arm.position) report([...arm_path, "position"], "The pickup needs its position beside the terminal tile.");
            if (arm.position && drill.position) {
                const distance = target.drop.front_end_position - target.drop.tile;
                if (arm.position.x - drill.position.x !== distance || arm.position.y !== drill.position.y - 2
                    || ![arm.position, drill.position].every(pos => Number.isInteger(pos.x - 0.5) && Number.isInteger(pos.y - 0.5))) {
                    const message = "The drill's position must feed tile 2 and the pickup's position must be south of tile 6.";
                    report([...at, "position"], message);
                    report([...arm_path, "position"], message);
                }
            }
        }
    });
    return problems;
}
