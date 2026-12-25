import { expect, it, vi } from "vitest";
import { generateClockAlternatives as generateBrowserAlternatives } from "../../browser";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import * as pricing from "../trial/priced-proof";

const configOf = () => loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);

it.each([
    ["the Node default", generateClockAlternatives, {}],
    ["the explicit Node opt-out", generateClockAlternatives, { prove_selected_clock: false }],
    ["the browser default", generateBrowserAlternatives, {}],
] as const)("keeps the ledger and skips priced proof with %s", async (_, generate, options) => {
    const config = await configOf();
    const price = vi.spyOn(pricing, "priceClockLedger").mockReturnValue(undefined);
    try {
        const result = generate(config, { logger: quiet, ...options });
        const selected = result.alternatives[result.selected_index];
        expect(selected.assessment.proof_ledger).toBeDefined();
        expect(result.alternatives.every(clock => clock.assessment.priced_proof === undefined)).toBe(true);
        expect(price).not.toHaveBeenCalled();
    } finally {
        price.mockRestore();
    }
});

it("prices the selected clock once when the configuration asks for deeper search", async () => {
    const default_config = await configOf();
    const config = { ...default_config, overrides: { ...default_config.overrides, search_for_fewer_wake_ups: true } };
    const price = vi.spyOn(pricing, "priceClockLedger").mockReturnValue(undefined);
    try {
        const result = generateClockAlternatives(config, { logger: quiet });
        const selected = result.alternatives[result.selected_index];
        expect(selected.assessment.proof_ledger).toBeDefined();
        expect(price).toHaveBeenCalledOnce();
        expect(price.mock.calls[0][0]).toBe(selected.assessment.proof_ledger);
    } finally {
        price.mockRestore();
    }
});
