import { game_fixture_paths } from "../../../tests/game/helpers/fixture-paths";
import { expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { entityRouteProblemsOf } from "../generate-blueprint-test-helpers";

it("selects a moving clock with reachable stacks and offers no clock for a backed-up belt", async () => {
    const config = await loadConfigFromFile(game_fixture_paths.DIFFERENT_ITEMS_CONFIG);
    const generated = generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
    expect(entityRouteProblemsOf(config, generated)).toEqual([]);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.verdict).toBe("stable");
    expect(selected.belt?.kind).toBe("moving");
    expect(selected.assessment.items_per_second).toBe(30);
    expect(selected.assessment.disturbance_trial).toMatchObject({ survives: true });
    expect(generated.alternatives.some(a => a.id === "planned")).toBe(false);
});
