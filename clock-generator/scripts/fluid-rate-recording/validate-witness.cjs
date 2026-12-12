"use strict";

const { VERSION, BUILD } = require("./protocol.cjs");

function invalid(reason, message) {
    return { capture_valid: false, reason, ...(message === undefined ? {} : { message }) };
}

function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateWitnessCapture(plan, manifest, trace) {
    if (Object.hasOwn(manifest, "harness_error")) return invalid("harness", manifest.harness_error);
    if (manifest.game_version !== VERSION || manifest.game_build !== BUILD) return invalid("game-build");
    if (trace === undefined) return invalid("missing-trace");

    const cells = new Map(plan.cells.map(cell => [cell.id, { cell, hasLayout: false, count: 0 }]));
    let header, calibration, release, end;
    for (const line of trace.split("\n")) {
        if (!line) continue;
        if (end !== undefined) return invalid("invalid-trace", "Record after the scheduled end");
        let row;
        try {
            row = JSON.parse(line);
        } catch (error) {
            return invalid("invalid-trace", error.message);
        }
        if (!isRecord(row)) return invalid("invalid-trace", "Expected a trace record");
        if (!header && row.kind !== "header") return invalid("missing-header");

        const copy = cells.get(row.copy);
        switch (row.kind) {
        case "header":
            if (header || !Number.isSafeInteger(row.tick)) return invalid("invalid-trace", "Unexpected trace header");
            if (row.mods?.base !== VERSION) return invalid("game-version");
            header = row;
            break;
        case "calibration":
            if (calibration || !isRecord(row.data)) return invalid("invalid-trace", "Unexpected calibration record");
            calibration = row.data;
            break;
        case "layout":
            if (!calibration) return invalid("missing-calibration");
            if (!copy || copy.hasLayout || !isRecord(row.data)) return invalid("invalid-trace", "Unexpected layout record");
            copy.hasLayout = true;
            break;
        case "wired": {
            if (!copy?.hasLayout || copy.start !== undefined) return invalid("invalid-trace", "Unexpected wiring record");
            const installed = header.tick + plan.setup_ticks;
            if (row.data?.clock?.installed_tick !== installed || !Number.isSafeInteger(row.tick)
                || row.tick <= installed || row.tick > installed + plan.circuit_ticks
                || (release !== undefined && row.tick !== release)) return invalid("trace-bounds", row.copy);
            release = copy.start = row.tick;
            break;
        }
        case "sample":
            if (copy?.start === undefined) return invalid("invalid-trace", "Sample outside its wired phase");
            if (copy.count > copy.cell.ticks || row.data?.tick !== copy.start + copy.count
                || row.data.phase !== copy.count % copy.cell.period) return invalid("sample-ticks", row.copy);
            if (copy.count === 0 && row.data.counter !== plan.release_counter) return invalid("release-counter", row.copy);
            copy.count++;
            break;
        case "end":
            if (!Number.isSafeInteger(row.tick)) return invalid("invalid-trace", "Invalid end tick");
            end = row.tick;
            break;
        case "stop":
            return invalid("probe-stop", row.reason);
        default:
            return invalid("invalid-trace", `Unknown trace record: ${row.kind}`);
        }
    }

    if (!header) return invalid("missing-header");
    if (!calibration) return invalid("missing-calibration");
    if (release === undefined || end !== release + plan.observation_ticks) return invalid("trace-bounds");
    for (const { cell, start, count } of cells.values()) {
        if (start === undefined) return invalid("trace-bounds", cell.id);
        if (count !== cell.ticks + 1) return invalid("sample-ticks", cell.id);
    }
    return {
        capture_valid: true, opening_tick: header.tick, release_tick: release, closing_tick: end,
        sample_counts: Object.fromEntries([...cells].map(([id, copy]) => [id, copy.count])),
    };
}

module.exports = { validateWitnessCapture };
