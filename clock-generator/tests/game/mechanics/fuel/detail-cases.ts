import type { FuelAction, FuelCase, FuelRun } from "./cases";

/** The runs with modules and beacons, spoiling fuel, exact doubles, other fuels and circuits: `detail` of probe.lua */

const BIOFLUX = "bioflux", EGG = "biter-egg", MASH = "nutrients-from-yumako-mash";
const four = (module: string): string[] => Array.from({length: 4}, () => module);
const SPEED_BEACON = ["speed-module-3", "speed-module-3"];
const ROOMY = {x: 16, y: 16, per_row: 6};

type Extra = Partial<FuelCase>;
const biochamber = (name: string, extra: Extra = {}): FuelCase =>
    ({name, entity: "biochamber", fuel: "nutrients", recipe: BIOFLUX, count: 90, mode: "work", ...extra});
const spawner = (name: string, extra: Extra = {}): FuelCase =>
    ({name, entity: "captive-biter-spawner", fuel: "bioflux", recipe: EGG, count: 3, mode: "work", ...extra});
const furnace = (name: string, entity: "stone-furnace" | "steel-furnace", extra: Extra = {}): FuelCase =>
    ({name, entity, fuel: "coal", count: 3, mode: "work", ...extra});
const drill = (name: string, extra: Extra = {}): FuelCase =>
    ({name, entity: "burner-mining-drill", fuel: "coal", count: 3, mode: "work", ...extra});

/** Effects on energy usage from the floor of -80% to the +1310% of the fastest samples; the number of beacons gives the fractions */
const FLOOR: Extra = {modules: four("efficiency-module-3")};
const BEACONS_3: Extra = {modules: four("productivity-module-3"), beacons: {count: 3, modules: SPEED_BEACON}};
const BEACONS_6: Extra = {modules: four("productivity-module-3"), beacons: {count: 6, modules: SPEED_BEACON}};
const BEACONS_8: Extra = {modules: four("productivity-module-3"), beacons: {count: 8, modules: SPEED_BEACON}};
const HIGH: Extra = {modules: four("productivity-module-3"), beacons: {count: 8, quality: "legendary", modules: SPEED_BEACON}};

const modules: FuelRun = {
    name: "modules", ticks: 1500, detail: true, global_power: true, pitch: ROOMY, scenarios: [
        biochamber("none"),
        biochamber("speed", {modules: four("speed-module")}),
        biochamber("productivity", {modules: four("productivity-module-3")}),
        biochamber("efficiency", {modules: ["efficiency-module", "quality-module-3", "quality-module-3"]}),
        biochamber("floor", FLOOR),
        biochamber("quality", {modules: four("quality-module-3")}),
        biochamber("one-of-each", {modules: ["speed-module-3", "productivity-module-3", "efficiency-module-3", "quality-module-3"]}),
        biochamber("beacon-1", {beacons: {count: 1, modules: SPEED_BEACON}}),
        biochamber("beacon-1-floor", {beacons: {count: 1, modules: ["efficiency-module-3", "efficiency-module-3"]}}),
        biochamber("beacons-3-efficiency", {modules: four("speed-module-3"), beacons: {count: 3, modules: ["efficiency-module-2", "efficiency-module-2"]}}),
        biochamber("beacons-3", BEACONS_3),
        biochamber("beacons-6", BEACONS_6),
        biochamber("beacons-8", BEACONS_8),
        biochamber("beacons-8-legendary", HIGH),
        biochamber("beacons-12", {beacons: {count: 12, modules: SPEED_BEACON}}),
    ],
};

/** Stopped for 300 ticks by its ingredients or a full output, and run out of fuel and given 2 items, at three effects */
const modules_stops: FuelRun = {
    name: "modules-stops", ticks: 1300, detail: true, global_power: true, pitch: ROOMY, scenarios:
        ([["floor", FLOOR], ["beacons-3", BEACONS_3], ["high", HIGH]] as [string, Extra][]).flatMap(([name, effect]) => [
            biochamber(`${name}-no-ingredients`, {...effect, gap: 600, gap_end: 900, gap_mode: "ingredients"}),
            biochamber(`${name}-full-output`, {...effect, gap: 600, gap_end: 900, gap_mode: "output"}),
            biochamber(`${name}-runout`, {...effect, count: 0, remaining_mj: 0.5, refuel: {"500": true}, refuel_count: 2}),
        ]),
};

/** A biochamber filled by an inserter where 180 of its buffers are more than 5 nutrients */
const modulesFeed = (): FuelCase[] =>
    ([["floor", FLOOR], ["beacons-3", BEACONS_3], ["beacons-6", BEACONS_6], ["beacons-8", BEACONS_8], ["high", HIGH]] as [string, Extra][]).flatMap(([name, effect]) => [
        biochamber(`${name}-idle`, {...effect, count: 0, mode: "feed-idle", inserter: "fast-inserter"}),
        biochamber(`${name}-idle-stack`, {...effect, count: 0, mode: "feed-idle", inserter: "stack-inserter"}),
        biochamber(`${name}-work`, {...effect, count: 0, mode: "feed", inserter: "stack-inserter"}),
    ]);

const spoil = (t: number, ticks = 10): FuelAction => ({t, act: "spoil_slot", ticks});
const spoiling: FuelRun = {
    name: "spoiling", ticks: 1300, detail: true, global_power: true, pitch: ROOMY, scenarios: [
        // partly spoiled fuel: how long the items last
        biochamber("biochamber-fresh", {count: 2}),
        biochamber("biochamber-half", {count: 2, fuel_spoiled: 0.5}),
        biochamber("biochamber-nearly", {count: 2, fuel_spoiled: 0.98}),
        // the item burns when its time is over
        biochamber("biochamber-while-burning", {count: 1, actions: [spoil(0, 60)]}),
        // the slot spoils: at work, with no ingredients, and run out with no ingredients; new fuel is put in later
        biochamber("biochamber-slot-working", {count: 5, actions: [spoil(100), {t: 500, act: "insert", name: "nutrients", count: 2}]}),
        biochamber("biochamber-slot-idle", {count: 5, remaining_mj: 1, gap: 0, gap_end: 400, gap_mode: "ingredients", actions: [spoil(100), {t: 700, act: "insert", name: "nutrients", count: 2}]}),
        biochamber("biochamber-slot-run-out", {count: 0, gap: 0, gap_end: 400, gap_mode: "ingredients",
            actions: [{t: 50, act: "insert", name: "nutrients", count: 3}, spoil(100), {t: 700, act: "insert", name: "nutrients", count: 2}]}),
        // fresh on old
        biochamber("biochamber-fresh-on-old", {count: 4, fuel_spoiled: 0.9, actions: [{t: 50, act: "insert", name: "nutrients", count: 3}]}),
        // an inserter with a chest of fresh fuel: the slot spoils, the hand spoils on its way, it adds fresh to old
        biochamber("biochamber-feed-slot", {count: 5, mode: "feed", actions: [spoil(100)]}),
        biochamber("biochamber-feed-hand", {count: 0, mode: "feed", inserter: "fast-inserter", actions: [{t: 6, act: "spoil_hand", ticks: 3}]}),
        biochamber("biochamber-feed-on-old", {count: 4, fuel_spoiled: 0.9, mode: "feed", inserter: "fast-inserter"}),
        spawner("spawner-half", {count: 1, remaining_mj: 0.3, fuel_spoiled: 0.5}),
        spawner("spawner-while-burning", {count: 1, actions: [spoil(0, 60)]}),
        spawner("spawner-slot-working", {remaining_mj: 0.5, actions: [spoil(100), {t: 500, act: "insert", name: "bioflux", count: 2}]}),
        spawner("spawner-slot-disabled", {remaining_mj: 0.2, gap: 50, gap_end: 400, gap_mode: "disabled", actions: [spoil(100), {t: 700, act: "insert", name: "bioflux", count: 2}]}),
        spawner("spawner-fresh-on-old", {fuel_spoiled: 0.9, actions: [{t: 50, act: "insert", name: "bioflux", count: 3}]}),
        spawner("spawner-feed-slot", {count: 5, mode: "feed", actions: [spoil(100)]}),
        spawner("spawner-feed-hand", {count: 0, mode: "feed", inserter: "fast-inserter", actions: [{t: 6, act: "spoil_hand", ticks: 3}]}),
    ],
};

/** Fuel that pays for exactly its crafts, and the first ticks of a restart */
const exact: FuelRun = {
    name: "exact", ticks: 900, detail: true, global_power: true, pitch: ROOMY, scenarios: [
        biochamber("biochamber-two-crafts", {recipe: MASH, count: 1}),
        biochamber("biochamber-two-crafts-refuelled", {recipe: MASH, count: 1, refuel: {"400": true}, refuel_count: 1}),
        biochamber("biochamber-four-crafts", {count: 3}),
        furnace("stone-three-crafts", "stone-furnace", {count: 0, remaining_mj: 0.864}),
        furnace("steel-three-crafts", "steel-furnace", {count: 0, remaining_mj: 0.432}),
        furnace("stone-one-craft-refuelled", "stone-furnace", {count: 0, remaining_mj: 0.288, refuel: {"400": true}}),
        spawner("spawner-one-craft", {count: 0, remaining_mj: 1}),
        drill("drill-two-ores", {count: 0, remaining_mj: 1.2}),
        ...(["ingredients", "output"] as const).flatMap(gap_mode => [
            furnace(`stone-restart-${gap_mode}`, "stone-furnace", {gap: 300, gap_end: 600, gap_mode}),
            furnace(`steel-restart-${gap_mode}`, "steel-furnace", {gap: 300, gap_end: 600, gap_mode}),
            biochamber(`biochamber-restart-${gap_mode}`, {recipe: MASH, count: 9, gap: 300, gap_end: 600, gap_mode}),
            biochamber(`biochamber-fraction-restart-${gap_mode}`, {recipe: MASH, ...BEACONS_3, gap: 300, gap_end: 600, gap_mode}),
        ]),
    ],
};

const signal = (off: number, on: number): FuelAction[] => [{t: off, act: "signal", on: false}, {t: on, act: "signal", on: true}];
/** Another fuel in the slot or the hand than the one that burns, fuel of a higher quality, and machines switched by a circuit */
const fuels_and_circuits: FuelRun = {
    name: "fuels-and-circuits", ticks: 1200, detail: true, global_power: true, prototypes: true, pitch: ROOMY, scenarios: [
        furnace("stone-wood-on-coal", "stone-furnace", {fuel: "wood", burning: "coal", remaining_mj: 0.2}),
        furnace("steel-solid-fuel-on-coal", "steel-furnace", {fuel: "solid-fuel", burning: "coal", remaining_mj: 0.2}),
        drill("drill-wood-on-coal", {fuel: "wood", burning: "coal", remaining_mj: 0.2}),
        furnace("stone-hand-wood", "stone-furnace", {mode: "feed", count: 1, remaining_mj: 0.5, chest: [{name: "wood", count: 100}]}),
        drill("drill-hand-wood", {mode: "feed", count: 1, remaining_mj: 0.5, chest: [{name: "wood", count: 100}]}),
        furnace("stone-mixed-chest", "stone-furnace", {mode: "feed", count: 0, chest: [{name: "coal", count: 2}, {name: "wood", count: 100}]}),
        // the hand is on its way with one fuel when another is put in the slot
        furnace("stone-hand-holds-wood", "stone-furnace", {mode: "feed", count: 0, remaining_mj: 0.5, chest: [{name: "wood", count: 100}], actions: [{t: 20, act: "insert", name: "coal"}]}),
        drill("drill-hand-holds-wood", {mode: "feed", count: 0, remaining_mj: 0.5, chest: [{name: "wood", count: 100}], actions: [{t: 20, act: "insert", name: "coal"}]}),
        biochamber("biochamber-hand-holds-normal", {mode: "feed", count: 0, remaining_mj: 1, actions: [{t: 20, act: "insert", name: "nutrients", quality: "legendary"}]}),
        biochamber("biochamber-legendary", {fuel_quality: "legendary", count: 3}),
        biochamber("biochamber-uncommon", {fuel_quality: "uncommon", count: 3}),
        biochamber("biochamber-legendary-feed", {fuel_quality: "legendary", count: 2, mode: "feed", inserter: "fast-inserter"}),
        spawner("spawner-legendary", {fuel_quality: "legendary", remaining_mj: 0.3}),
        furnace("circuit-stone", "stone-furnace", {circuit: true, actions: signal(600, 900)}),
        furnace("circuit-steel", "steel-furnace", {circuit: true, actions: signal(600, 900)}),
        drill("circuit-drill", {circuit: true, actions: signal(600, 900)}),
        biochamber("circuit-biochamber", {count: 10, circuit: true, actions: signal(600, 900)}),
        spawner("circuit-spawner", {circuit: true, actions: signal(650, 900)}),
    ],
};

/** An inserter with fuel of a higher quality in its chest, the same with normal fuel, and both qualities in one chest */
const fuel_quality: FuelRun = {
    name: "fuel-quality", ticks: 1200, detail: true, global_power: true, pitch: ROOMY, scenarios: [
        furnace("coal-normal", "stone-furnace", {mode: "feed", count: 0, chest: [{name: "coal", count: 100}]}),
        furnace("coal-legendary", "stone-furnace", {mode: "feed", count: 0, chest: [{name: "coal", count: 100, quality: "legendary"}]}),
        biochamber("nutrients-normal", {mode: "feed", count: 0, chest: [{name: "nutrients", count: 100}]}),
        biochamber("nutrients-legendary", {mode: "feed", count: 0, chest: [{name: "nutrients", count: 100, quality: "legendary"}]}),
        furnace("coal-normal-then-legendary", "stone-furnace", {mode: "feed", count: 0, chest: [{name: "coal", count: 50}, {name: "coal", count: 50, quality: "legendary"}]}),
        furnace("coal-legendary-then-normal", "stone-furnace", {mode: "feed", count: 0, chest: [{name: "coal", count: 50, quality: "legendary"}, {name: "coal", count: 50}]}),
        // two of each: a nutrient burns for 240 ticks, so the slot runs empty and the other quality follows within the run
        biochamber("nutrients-two-of-each", {mode: "feed", count: 0, chest: [{name: "nutrients", count: 2}, {name: "nutrients", count: 2, quality: "legendary"}]}),
    ],
};

export const DETAIL_RUNS: FuelRun[] = [
    modules,
    modules_stops,
    {name: "modules-feed-hand-1", ticks: 900, detail: true, global_power: true, pitch: ROOMY,
        force: {inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0}, scenarios: modulesFeed()},
    {name: "modules-feed-hand-4", ticks: 900, detail: true, global_power: true, pitch: ROOMY, scenarios: modulesFeed()},
    spoiling,
    exact,
    fuels_and_circuits,
    fuel_quality,
];
