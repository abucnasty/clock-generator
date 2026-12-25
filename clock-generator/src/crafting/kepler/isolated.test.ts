import * as witnesses from "../assessment";
import { expect, test, vi } from "vitest";
import { alternativeIdOf, strategyListedAs, strategyOf } from "../clock/clock-strategy";
import { STRATEGY_STATUS } from "../alternatives/explore";
import { runnable } from "../alternatives/alternatives-types";
import { keplerDefinition, assessKepler } from "./isolated";
import * as checker from "../alternatives/alternatives-run-one";
import { withMakerLog } from "../run-log/maker-log";
import { default_logger } from "../../common/logger";
import type { Config } from "../../config";

test("Kepler has its own listing before witness attachment and no ordinary slot", () => {
    const definition = keplerDefinition(() => { throw Error("not scheduled"); });
    expect(definition.id).toBe("kepler_chest_v1");
    const result = { used_terminal_swing_count: 1, fuel_hand_room_ticks: {} };
    const listed = strategyListedAs(strategyOf(definition.strategy, result, { destroyed_target: false }), {});
    expect(alternativeIdOf(listed, definition)).toBe("kepler_chest_v1");
    expect(listed.tuning_method).toBe("calculated");
    expect(STRATEGY_STATUS).not.toHaveProperty(definition.id);
    expect(runnable([definition], {})).toEqual([]);
    expect(runnable([definition], { explore_strategies: true })).toEqual([]);
});


test("each direct assessment gets fresh caches and refuses ordinary observation", () => {
    const release = vi.spyOn(witnesses, "releaseReturnWitnessInterning");
    const check = vi.spyOn(checker, "runAlternativeOf").mockReturnValue(null);
    const assess = () => assessKepler({} as Config, default_logger, () => { throw Error("unexpected run"); });
    try {
        expect(() => withMakerLog(() => {}, assess)).toThrow();
        expect(check).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
        assess();
        assess();
        const [first, second] = check.mock.calls;
        expect(first[0].id).toBe("kepler_chest_v1");
        expect(first[3]).toBeUndefined();
        expect(first[4]).toEqual(new Set());
        expect(first[5]).toEqual(new Map());
        expect(first[4]).not.toBe(second[4]);
        expect(first[5]).not.toBe(second[5]);
        expect(release).toHaveBeenCalledTimes(2);
        check.mockImplementationOnce(() => { throw Error("failed"); });
        expect(assess).toThrow("failed");
        expect(release).toHaveBeenCalledTimes(3);
    } finally {
        check.mockRestore();
        release.mockRestore();
    }
});
