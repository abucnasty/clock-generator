import fs from "fs";
import { expect, it } from "vitest";
import { jellynut } from "../../tests/crafting/by-product-builds";
import { config_paths } from "./config-paths";
import { loadConfigFromFile, parseConfig } from "./loader";
import { setpointsOf } from "./setpoints-of";
import type { Config } from "./schema";

const listed = (config: Config) => setpointsOf(config).map(({ item, counts, items_per_second, per_copy, belts }) =>
    ({ item: item.name, counts, items_per_second, per_copy: per_copy.toDecimal(), ...(belts !== undefined && { belts }) }));

it("gives the circuits of the processing unit build, taken off both lanes of their export belt, as its second setpoint", async () => {
    // the config: 80 processing units a second, and consumers outside it take 40 circuits a second off each lane of belt 2, one copy
    const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    expect(listed(config)).toEqual([
        { item: "processing-unit", counts: "made", items_per_second: 80, per_copy: 80 },
        { item: "electronic-circuit", counts: "made", items_per_second: 80, per_copy: 80, belts: [2] },
    ]);
});

it("adds up the lanes of one item of an old configuration with rates on its lanes, times the copies", async () => {
    // the same file with two copies: the lane rates are of one copy, 40 and 40, and the setpoint of both
    const raw = JSON.parse(fs.readFileSync(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT, "utf8")) as { setpoint: object };
    const config = await parseConfig(JSON.stringify({ ...raw, setpoint: { ...raw.setpoint, copies: 2 } }));
    expect(listed(config)).toEqual([
        { item: "processing-unit", counts: "made", items_per_second: 80, per_copy: 40 },
        { item: "electronic-circuit", counts: "made", items_per_second: 160, per_copy: 80, belts: [2] },
    ]);
});

it("keeps a rate on a lane of the setpoint's item where the setpoint counts it destroyed", async () => {
    const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const destroyed = { ...config, setpoint: { ...config.setpoint, item: { name: "electronic-circuit", quality: "normal" }, counts: "destroyed" } } as Config;
    expect(listed(destroyed).map(it => [it.item, it.counts, it.items_per_second])).toEqual([["electronic-circuit", "destroyed", 80], ["electronic-circuit", "made", 80]]);
    const made = { ...destroyed, setpoint: { ...destroyed.setpoint, counts: "made" } } as Config;
    expect(listed(made).map(it => it.item)).toEqual(["electronic-circuit"]);
});

it("drops the rate on the lane of a by-product", () => {
    expect(listed(jellynut([7.5])).map(it => it.item)).toEqual(["jelly"]);
});
