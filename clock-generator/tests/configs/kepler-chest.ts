import fs from "node:fs";
import path from "node:path";
export const sample = () => JSON.parse(fs.readFileSync(path.resolve(__dirname,
    "../../resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"), "utf8"));
export type Edit = (c: ReturnType<typeof sample>) => void;
const original = { iron: 1, cable: 3, product: 4 };
const renamed = { iron: 44, cable: 9, product: 21 };
const remap: Edit = c => {
    const ids: Record<string, Record<number, number>> = {
        machine: { 1: 8 }, belt: { 1: 12 }, chest: { 2: 19, 3: 17 }, inserter: { 1: 44, 3: 9, 4: 21 },
    };
    for (const type of Object.keys(ids)) for (const entity of c[type + "s"]) entity.id = ids[type][entity.id];
    for (const arm of c.inserters) for (const end of [arm.source, arm.sink]) end.id = ids[end.type][end.id];
};
const reverse: Edit = c => {
    for (const group of [c.machines, c.belts, c.chests, c.inserters]) group.reverse();
};
export const variants: [string, Edit, typeof original][] = [
    ["typed ID collisions", () => {}, original],
    ["remapped", remap, renamed],
    ["reversed", reverse, original],
    ["both", c => { remap(c); reverse(c); }, renamed],
    ["chests only", c => c.chests.reverse(), original],
    ["exact fraction", c => { c.setpoint.items_per_second = { numerator: 2, denominator: 1 }; }, original],
    ["omitted defaults", c => {
        delete c.inserters[0].source.pickup_length;
        delete c.inserters[0].stack_size;
        delete c.inserters[2].stack_size;
        delete c.chests[1].item_filter;
        delete c.setpoint.item.quality;
        for (const arm of c.inserters) { delete arm.prototype; delete arm.quality; }
    }, original],
    ["explicit defaults and metadata", c => {
        c.setpoint.counts = "made";
        c.inserters[0].filter_mode = "whitelist";
        c.chests[0].remove_unfiltered_items = false;
        Object.assign(c.machines[0], { quality: "normal", position: { x: 1, y: 2 }, mirror: true, direction: 4 });
        c.belts[0].strategy = "normal";
    }, original],
];
export const misses: [string, Edit, string][] = [
    ["hand five", c => c.inserters[1].stack_size = 5, "service"],
    ["one", c => c.setpoint.items_per_second = 1, "rate"],
    ["three", c => c.setpoint.items_per_second = 3, "rate"],
    ["wrong source", c => c.inserters[1].source.id = 3, "routing"],
    ["second feeder", c => c.inserters.push({ ...c.inserters[1], id: 5 }), "unsupported"],
    ["productive", c => c.machines[0].productivity = 1, "unsupported"],
    ["quality", c => c.inserters[1].quality = "rare", "service"],
    ["forced count", c => c.overrides = { terminal_swing_count: 1 }, "unsupported"],
    ["missing ID", c => delete c.inserters[1].id, "ambiguous"],
    ["duplicate ID", c => c.inserters[1].id = 1, "ambiguous"],
    ["duplicate chest", c => c.chests[1].id = 2, "ambiguous"],
    ["duplicate reference", c => c.inserters[2].sink.id = 2, "routing"],
    ["dangling", c => c.inserters[2].sink.id = 99, "routing"],
    ["missing kept-fed", c => delete c.inserters[0].source.front_end_supply, "routing"],
    ["removing source", c => c.chests[0].remove_unfiltered_items = true, "routing"],
    ["count", c => c.chests[0].item_filter[0].request_count--, "routing"],
    ["extra filter", c => c.chests[0].item_filter.push(c.chests[0].item_filter[0]), "routing"],
    ["blacklist", c => c.inserters[0].filter_mode = "blacklist", "service"],
    ["animation", c => c.inserters[1].overrides = { animation: { pickup_duration_ticks: 1 } }, "service"],
    ["control", c => c.inserters[1].overrides = { enable_control: { mode: "ALWAYS" } }, "service"],
    ["side", c => { delete c.inserters[0].source.pickup_layout; delete c.inserters[0].source.front_end_supply; }, "routing"],
    ["other lane", c => c.inserters[0].source.near_lane = 2, "routing"],
    ["offset", c => c.setpoint.copy_offset = { x: 2, y: 0 }, "unsupported"],
    ["supply", c => c.belts[0].lanes[0].supply_rate = 5, "unsupported"],
    ["energy", c => c.machines[0].energy_consumption_bonus = 0, "unsupported"],
];
