import type { Config } from "../../config";
import { isClockOffControl, windowsNeverOpen } from "../../config/outside-supply";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import { outputLinesPreflightRegistrations } from "../../config/output-lines-plan";
import { FactorioDataService } from "../../data/factorio-data-service";
import { canonicalKey } from "./canonical-key";

const CLOCK_NUMBERS = new Set(["window_cycle_ticks", "latency_ticks", "decider_build_order"]);

const isTick = (value: unknown): boolean => Number.isFinite(value) && !Object.is(value, -0);

/**
 * Whether a control is a clock of ordinary numbers. The checks read its mode and whether a window can open, but the core's preflight of the output
 * lines decodes the whole config and refuses one with a member it does not know, a number that is not finite or a -0.
 */
function isOrdinaryClock(control: EnableControlOverrideConfig | undefined): boolean {
    return control?.mode === "CLOCKED" && Object.entries(control).every(([member, value]) => member === "mode"
        || (member === "ranges"
            ? Array.isArray(value) && value.every(range => Object.keys(range).length === 2 && isTick(range.start) && isTick(range.end))
            : CLOCK_NUMBERS.has(member) && isTick(value)));
}

function withoutTicks<T extends { overrides?: { enable_control?: EnableControlOverrideConfig } }>(entity: T) {
    const control = entity.overrides?.enable_control;
    return isOrdinaryClock(control) && !windowsNeverOpen(control)
        ? { ...entity, overrides: { ...entity.overrides, enable_control: "clock" } } : entity;
}

/**
 * Everything the checks of a run read, written out: the config without the ticks of its clocks that can open, the start, the game data and
 * the core's preflight. Null where the config holds a value that a key cannot tell apart from another (`canonicalKey`).
 */
export function checkedBuildKey(config: Config, cold_start: boolean): string | null {
    const { inserters, drills } = config;
    // a clock's off form reads as a user's `[]` in the key: a config with one has no key, so it is checked each time
    if (inserters.some(it => isClockOffControl(it.overrides?.enable_control))
        || drills?.configs.some(it => isClockOffControl(it.overrides?.enable_control))) return null;
    return canonicalKey([FactorioDataService.data_revision, outputLinesPreflightRegistrations(), cold_start, {
        ...config,
        inserters: inserters.map(withoutTicks),
        ...(drills !== undefined && { drills: { ...drills, configs: drills.configs.map(withoutTicks) } }),
    }]);
}

/** The keys of the builds that passed a check, the last ones asked for */
export class PassedBuilds {
    private readonly keys = new Set<string>();
    private characters = 0;

    constructor(private readonly max_builds: number, private readonly max_characters: number) {}

    has(key: string): boolean {
        if (!this.keys.delete(key)) return false;
        this.keys.add(key);
        return true;
    }

    keep(key: string): void {
        if (this.has(key)) return;
        this.keys.add(key);
        this.characters += key.length;
        for (const oldest of this.keys) {
            if (this.keys.size <= this.max_builds && this.characters <= this.max_characters) break;
            this.keys.delete(oldest);
            this.characters -= oldest.length;
        }
    }
}
