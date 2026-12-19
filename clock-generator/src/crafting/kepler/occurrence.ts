import { proposeChest } from "./propose";
import { completeProof } from "./verify";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { decodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { sha256 } from "../../common/sha256";
import type { Config } from "../../config";
import type { ClockAlternative } from "../alternatives-types";
import { clockIdentityInput } from "../clock-identity-input";
import { KEPLER_RULE } from "../clock-strategy";
import type { EntityRoutes } from "../enable-control-router";
import { canonicalVerificationJson as canonical } from "../verification-signature";

/* eslint-disable @typescript-eslint/naming-convention -- Match the worker request and export reference fields. */
export type Binding = Readonly<{ runId: number; requestId: string; ordinaryRevision: string; inputKey: string }>;
export type Versions = Readonly<{ engine: string; data: string; options: string; planning: string }>;
export type Ref = Binding & Readonly<{ rule: typeof KEPLER_RULE; controlsKey: string; variant: "plain" }>;
/* eslint-enable @typescript-eslint/naming-convention */
export type PlainExport = Readonly<{ blueprint: string; schedule: string }>;
export interface Attachment {
    clock: ClockAlternative;
    routes: EntityRoutes;
    location: Readonly<{
        origin: "ordinary" | "kepler";
        stage: string;
        pass: string;
        wait: number | null;
        task: string;
        lineage: readonly string[];
        ordinal: number;
    }>;
}

export function inputKeyOf(config: Config, versions: Versions): string {
    return sha256(canonical({ config, versions }));
}

function bindingOf({ runId, requestId, ordinaryRevision, inputKey }: Binding): Binding {
    return { runId, requestId, ordinaryRevision, inputKey };
}

// Preserve array order (including build order and ranges). Only map keys are canonicalized.
function snapshot(request: Binding, config: Config, versions: Versions, { clock, routes, location }: Attachment) {
    const { id, maker, strategy, result, assessment, return_witnesses, qualification, verdict } = clock;
    const controls = canonical({
        period: result.schedule.counted_ticks, latency: CIRCUIT_LATENCY_TICKS, windows: result.clock_windows,
        routes: Object.fromEntries(routes), strategy, schedule: result.schedule,
        unplanned: result.unplanned_inserter_clocks, alwaysOn: result.always_on_reasons,
        swings: result.used_terminal_swing_count, lcm: result.used_lcm,
    });
    const identity = canonical({
        request: bindingOf(request), versions, config, location, id, maker, controls,
        proof: assessment.proof_ledger, recovery: assessment.disturbance_trial, return_witnesses, qualification, verdict,
        behavior: clockIdentityInput(result),
    });
    return { identity, controls };
}

export function occurrenceOf(request: Binding, config: Config, versions: Versions, attachment: Attachment) {
    const { identity, controls } = snapshot(request, config, versions, attachment);
    return { key: sha256(identity), controlsKey: sha256(controls) };
}

function requireCandidate(config: Config, { clock, routes, location }: Attachment) {
    const { id, maker, strategy, assessment, return_witnesses: witnesses, result } = clock;
    if (!location.stage || !location.task || !location.pass || !Array.isArray(location.lineage) ||
        !Number.isSafeInteger(location.ordinal) || location.ordinal < 0) throw Error("Missing comparison occurrence");
    if (location.origin !== "kepler" || id !== KEPLER_RULE || maker !== id || strategy.id !== id ||
        strategy.routing.router !== "direct" || strategy.tuning_method !== "calculated" ||
        clock.rounded || result.subtick || result.schedule.counted_ticks !== 480) throw Error("Invalid comparison listing");
    const keys = Object.keys(result.clock_windows);
    if (routes.size !== 3 || keys.length !== 3 || keys.some(key => {
        const route = routes.get(key);
        return route?._tag !== "Right" || route.right.kind !== "catalog" || route.right.id !== id ||
            route.right.tuning_method !== "calculated";
    })) throw Error("Invalid comparison routes");

    const proposal = proposeChest(config);
    const ledger = assessment.proof_ledger;
    if (proposal.kind !== "proposal" || !ledger || !witnesses || !completeProof(clock, proposal)) throw Error("Incomplete proof");
    const seen = new Set<number>();
    for (const witness of witnesses) {
        const index = witness.ledger_index;
        const row = ledger[index];
        if (!Number.isSafeInteger(index) || seen.has(index) || witness.clock !== id ||
            row?.status !== "proved" || row.part !== witness.part || witness.exact !== (row.evidence.drift_per_repeat === 0) ||
            (row.part === "recovery" && (row.loss !== witness.loss || row.plan_index !== witness.plan_index ||
                row.copies_run !== witness.copies_run))) throw Error("Mismatched return witness");
        seen.add(index);
    }
    if (ledger.some((row, i) => row.status === "proved" && row.part !== "first_span" && !seen.has(i))) {
        throw Error("Missing return witness");
    }
}

export function exportKeyOf({ blueprint, schedule }: PlainExport): string {
    return sha256(JSON.stringify([blueprint, schedule]));
}

/** One store per request. The native adapter must complete verification and replay before publication. */
export function comparisonStore(request: Binding, config: Config, versions: Versions) {
    const binding = bindingOf(request);
    if (!Number.isSafeInteger(binding.runId) || !binding.requestId || !binding.ordinaryRevision ||
        ![versions.engine, versions.data, versions.options, versions.planning]
            .every(value => typeof value === "string" && value.trim().length > 0)) throw Error("Missing comparison binding");
    const input = canonical({ config, versions });
    if (sha256(input) !== binding.inputKey) throw Error("Stale comparison input");
    let closed = false;
    let entry: { attachment: Attachment; identity: string; ref: Ref; bytes: PlainExport; export_key: string; file: string } | undefined;

    function clear() {
        closed = true;
        entry = undefined;
    }

    function publish(attachment: Attachment, plain: PlainExport) {
        if (closed || entry) {
            clear();
            throw Error("Expired or ambiguous comparison");
        }
        closed = true;
        if (canonical({ config, versions }) !== input) throw Error("Changed comparison input");
        requireCandidate(config, attachment);
        const { result } = attachment.clock;
        const file = JSON.stringify({ blueprint: result.blueprint });
        const bytes = Object.freeze({ blueprint: plain.blueprint, schedule: plain.schedule });
        if (!bytes.blueprint.startsWith("0") || JSON.stringify(decodeBlueprintFileBrowser(bytes.blueprint)) !== file ||
            bytes.schedule !== JSON.stringify(result.schedule)) throw Error("Changed plain export");
        const { identity, controls } = snapshot(binding, config, versions, attachment);
        const ref: Ref = Object.freeze({ ...binding, rule: KEPLER_RULE, controlsKey: sha256(controls), variant: "plain" });
        const export_key = exportKeyOf(bytes);
        entry = { attachment, identity, ref, bytes, export_key, file };
        return { ref, exportKey: export_key };
    }

    function resolve(current: Binding, ref: Ref, export_key: string): PlainExport | undefined {
        if (!entry || canonical(bindingOf(current)) !== canonical(binding) || canonical(ref) !== canonical(entry.ref) ||
            entry.export_key !== export_key || exportKeyOf(entry.bytes) !== export_key) return undefined;
        const { attachment, bytes, file, identity } = entry;
        const { result } = attachment.clock;
        try {
            requireCandidate(config, attachment);
        } catch {
            clear();
            return undefined;
        }
        if (snapshot(binding, config, versions, attachment).identity !== identity ||
            JSON.stringify({ blueprint: result.blueprint }) !== file || JSON.stringify(result.schedule) !== bytes.schedule) {
            clear();
            return undefined;
        }
        return bytes;
    }
    return { publish, resolve, clear };
}
