import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { quiet } from "./generate-blueprint-test-helpers";
import { primaryDefinition } from "./alternatives/alternatives-definitions";
import { withoutOutsideSupply } from "../config/outside-supply";

it("tries the grouped option when primary planning first hits the cycle limit", async () => {
    const sample = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
    const result = primaryDefinition(withoutOutsideSupply(sample), { logger: quiet }).run();
    expect(result.swing_backoff_report?.primitive_grouped_attempt?.strategy).toBe("primitive-grouped");
}, 120_000);
