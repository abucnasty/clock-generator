import { isPlainData } from "../../common/plain-data";
import type { Config } from "../../config";
import { canonicalKey } from "./canonical-key";
import { hasOutOfCycleControl } from "./sampled-start-memo";
import type { RunOptions, SimulationStabilityCheck } from "./unclocked-run-types";

const MAX_BUILD_CHARACTERS = 512 * 1024;
const MAX_BUILD_KEY_CHARACTERS = 2 * 1024 * 1024;
const MAX_SHIFT_KEY_CHARACTERS = 6 * 1024 * 1024;
const MAX_STARTS = 384;
const deflate = typeof process === "undefined" ? undefined
    : (process.getBuiltinModule?.("node:zlib") as typeof import("node:zlib") | undefined)?.deflateRawSync;

type Key = { build: string; shift: string };

export function shortStartKey(configuration: Config, options: Omit<RunOptions, "logger">, audit: unknown,
    data_revision: number): Key | null {
    if (!isPlainData(configuration, MAX_BUILD_CHARACTERS) || !isPlainData(options, MAX_BUILD_CHARACTERS)
        || configuration.setpoint.counts === "destroyed" || hasOutOfCycleControl(configuration)) return null;
    // The resolved clock controls are on inserters and drills. Keep the other config fields once, including the
    // original field order. Each shift still compares the complete ordered request by value.
    const { inserters, drills, ...rest } = configuration;
    const build = canonicalKey([data_revision, Object.keys(configuration), rest]);
    const shift = canonicalKey([inserters, drills, options, audit]);
    if (build === null || build.length > MAX_BUILD_CHARACTERS || shift === null || shift.length > MAX_BUILD_CHARACTERS) return null;
    // Compare the losslessly compressed text itself. Large sets of shifted windows share enough structure to fit
    // the memo alongside other phases. The prefix keeps compressed keys distinct from ordinary text keys.
    return { build, shift: deflate !== undefined && shift.length > 4096
        ? `z${deflate(shift, { level: 1 }).toString("latin1")}` : `s${shift}` };
}

type Answer = number | SimulationStabilityCheck;

/** Completed short checks for one quiet generation. No build, history or stock recording survives the check. */
export class ShortStartMemo<T extends Answer> {
    private readonly builds = new Map<string, number>();
    private readonly answers = new Map<string, T>();
    private build_characters = 0;
    private shift_characters = 0;

    get({ build, shift }: Key): T | undefined {
        const id = this.builds.get(build);
        if (id === undefined) return undefined;
        const key = `${id}:${shift}`;
        const saved = this.answers.get(key);
        if (saved === undefined) return undefined;
        this.answers.delete(key);
        this.answers.set(key, saved);
        return typeof saved === "number" ? saved : Object.assign({}, saved);
    }

    save({ build, shift }: Key, value: T): void {
        // Leave compound verdicts, including failure labels and observed export spans, with their original callers.
        if (typeof value === "number" ? !Number.isFinite(value) : !isCompactCheck(value) || value.holds !== true) return;
        let id = this.builds.get(build);
        if (id === undefined) {
            if (this.build_characters + build.length > MAX_BUILD_KEY_CHARACTERS) {
                this.builds.clear();
                this.answers.clear();
                this.build_characters = 0;
                this.shift_characters = 0;
            }
            id = this.builds.size;
            this.builds.set(build, id);
            this.build_characters += build.length;
        }
        const key = `${id}:${shift}`;
        if (this.answers.has(key)) return;
        this.answers.set(key, typeof value === "number" ? value : Object.assign({}, value));
        this.shift_characters += key.length;
        for (const oldest of this.answers.keys()) {
            if (this.answers.size <= MAX_STARTS && this.shift_characters <= MAX_SHIFT_KEY_CHARACTERS) break;
            this.answers.delete(oldest);
            this.shift_characters -= oldest.length;
        }
    }
}

function isCompactCheck(check: SimulationStabilityCheck): boolean {
    return Reflect.ownKeys(check).every(key => {
        if (typeof key !== "string") return false;
        const field = Object.getOwnPropertyDescriptor(check, key)!;
        return field.enumerable && "value" in field && (field.value === undefined
            || typeof field.value === "boolean" || typeof field.value === "number");
    });
}
