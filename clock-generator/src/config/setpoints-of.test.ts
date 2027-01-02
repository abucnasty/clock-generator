import { expect, it } from "vitest";
import { config_paths } from "./config-paths";
import { loadConfigFromFile } from "./loader";
import { setpointsOf } from "./setpoints-of";

it("gives the circuits of the processing unit build, taken off both lanes of their export belt, as its second setpoint", async () => {
    // the config: 80 processing units a second, and consumers outside it take 40 circuits a second off each lane of belt 2, one copy
    const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    expect(setpointsOf(config).map(({ item, counts, items_per_second, per_copy }) => ({ item: item.name, counts, items_per_second, per_copy: per_copy.toDecimal() })))
        .toEqual([
            { item: "processing-unit", counts: "made", items_per_second: 80, per_copy: 80 },
            { item: "electronic-circuit", counts: "made", items_per_second: 80, per_copy: 80 },
        ]);
});
