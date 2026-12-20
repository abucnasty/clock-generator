import type { ClockAlternativeTask, SmallerTimeStudyAllowanceState } from "../../alternatives-types";
import type { Stage } from "./stages";
import { scheduledTask } from "./gates";
import { hasListedIdCollision, type ListedClockRun, SMALLER_TIME_STUDY_MAKER } from "../rank";
import { SHORT_PERIOD_CLOCK_ID } from "../verification/eligibility";
import { TAKT_WITNESS_MAKER } from "../../takt-witness-task";
import { TIGHTEN_SELECTED_MAKER } from "../../tighten-selected-task";

/** Full canonical values. A null proof explicitly records absence. */
export interface Evidence {
    origin: string;
    lineage: string[];
    ordinal: number;
    controls: string;
    plan: string;
    required: boolean;
    priceable: boolean;
    proof: string | null;
}

export interface Binding {
    run: string;
    attempt: number;
    stage: Stage;
    slot: number;
    pass: number;
    wait: number | null;
    task: ClockAlternativeTask;
    config: object;
    data: string;
    engine: string;
    model: string;
    plan: string;
    signatures: string[];
    listed_ids?: string[];
    listing?: string;
    allowance?: SmallerTimeStudyAllowanceState;
    cut?: boolean;
    observed?: boolean;
    rows: Evidence[];
}

/** Compare plain request snapshots recursively. Preserve array order and
 * distinguish missing properties from explicit values, independent of key order. */
function equal(a: unknown, b: unknown): boolean {
    if (typeof a !== "object" || !a || typeof b !== "object" || !b) return Object.is(a, b);
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    } else if (![null, Object.prototype].includes(Object.getPrototypeOf(a))
        || ![null, Object.prototype].includes(Object.getPrototypeOf(b))) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key)
        && equal(Reflect.get(a, key), Reflect.get(b, key)));
}

function text(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function strings(value: unknown): value is string[] {
    return Array.isArray(value) && Object.keys(value).length === value.length && value.every(text);
}

function plain(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value)
        && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function snapshot(value: unknown, path = new Set<object>()): boolean {
    if (value === null || value === undefined || typeof value === "boolean" || typeof value === "string") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (!(plain(value) || Array.isArray(value)) || path.has(value)) return false;
    path.add(value);
    const valid = Array.isArray(value)
        ? Object.keys(value).length === value.length && value.every(item => snapshot(item, path))
        : Object.values(value).every(item => snapshot(item, path));
    path.delete(value);
    return valid;
}

function nonempty(value: unknown) {
    return plain(value) && Object.values(value).some(item => item !== undefined && item !== null);
}

function configuration(value: unknown) {
    if (!plain(value) || !nonempty(value) || !snapshot(value)) return false;
    return !("original" in value || "effective" in value) || (nonempty(value.original) && nonempty(value.effective));
}

function validRow(row: Evidence) {
    return !!row && text(row.origin) && strings(row.lineage) && row.lineage.length > 0
        && Number.isSafeInteger(row.ordinal) && row.ordinal >= 0 && text(row.controls) && text(row.plan)
        && typeof row.required === "boolean" && typeof row.priceable === "boolean"
        && (row.proof === null ? !row.required && !row.priceable : text(row.proof));
}

function allowed(b: Binding) {
    if (!b || !b.task || !text(b.task.id) || typeof b.task.only_when_needed !== "boolean"
        || !text(b.run) || !Number.isSafeInteger(b.attempt) || b.attempt < 1
        || !Number.isSafeInteger(b.pass) || b.pass < 0 || !configuration(b.config)
        || (b.listing !== undefined && !text(b.listing))
        || (b.allowance !== undefined && (!b.allowance || typeof b.allowance.decided !== "boolean"
            || !strings(b.allowance.tried)))) return false;
    const { task, slot, wait } = b;
    if (task.id === SMALLER_TIME_STUDY_MAKER || ((task.id === "primary" || task.id === SHORT_PERIOD_CLOCK_ID)
        && (task.only_when_needed || task.deferred_lower_swings))) return false;
    if (task.id === SHORT_PERIOD_CLOCK_ID ? slot !== -1 || wait !== null
        : task.id === "primary" ? slot !== 0 : !Number.isSafeInteger(slot) || slot <= 0) return false;
    return !b.observed && !b.cut && canCaptureReplay(task) && !task.wake_less_fallback && !task.explored
        && task.id !== TAKT_WITNESS_MAKER
        && task.id !== TIGHTEN_SELECTED_MAKER && text(b.plan) && text(b.model) && text(b.engine) && text(b.data)
        && Array.isArray(b.rows) && strings(b.signatures)
        && (wait === null || (Number.isSafeInteger(wait) && wait >= 0));
}

export function canCaptureReplay(task: ClockAlternativeTask): boolean {
    return !task.fallback && !task.coordinated_sources && !task.region_layer;
}

export function smallerStudyForReuse(stage: Stage, id: string) {
    return id !== "derived" ? "absent" : stage === "find" ? "required" : "optional";
}

/** Compare all rows, including verified merges, children and the smaller
 * study, before returning any rebound work. Empty runs still check the task. */
export function rebind(saved: Binding, target: Binding, smaller?: ListedClockRun | null): Binding | undefined {
    if (!allowed(saved) || !allowed(target) || saved.task.id !== target.task.id || saved.slot !== target.slot
        || (saved.run === target.run && saved.attempt === target.attempt)
        || (saved.stage !== "find" && saved.stage !== "default")
        || (target.stage !== "improve" && target.stage !== "optimize")) return;
    if (smallerStudyForReuse(saved.stage, saved.task.id) !== "absent") {
        // A serial replay may see additional IDs from an earlier slot. A
        // removed ID could uncover a child discarded during the first run.
        const before = saved.listed_ids;
        const after = target.listed_ids;
        if (!strings(before) || !strings(after) || smaller === undefined || before.some(id => !after.includes(id))) return;
        if (hasListedIdCollision([{ alternatives: after.map(id => ({ id })) }], smaller)) return;
    }
    // A reused pass promotes conditional searches. Compare task semantics,
    // leaving labels and pass indices out of the assessment key.
    const promoted = scheduledTask(saved.task, true);
    if (target.task.only_when_needed !== saved.task.only_when_needed
        || target.task.deferred_lower_swings !== saved.task.deferred_lower_swings) {
        if (target.task.only_when_needed !== promoted.only_when_needed
            || target.task.deferred_lower_swings !== promoted.deferred_lower_swings) return;
    }
    if (target.task.id !== SHORT_PERIOD_CLOCK_ID && (saved.listing !== target.listing
        || !equal(saved.signatures, target.signatures) || !equal(saved.allowance, target.allowance))) return;
    if (saved.wait !== target.wait || !equal(saved.config, target.config) || saved.engine !== target.engine
        || saved.data !== target.data || saved.model !== target.model || saved.plan !== target.plan
        || saved.rows.length !== target.rows.length) return;
    for (const [index, row] of saved.rows.entries()) {
        if (!validRow(row) || !validRow(target.rows[index]) || !equal(row, target.rows[index])) return;
    }
    return structuredClone(target);
}
