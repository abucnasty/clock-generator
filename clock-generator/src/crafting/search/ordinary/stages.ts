import { nextOutputSwingPass, qualifiesAtOutputWait, type OutputSwingPass, type OutputSwingReport } from "../../generate/output-swing-pass";

export type Stage = "default" | "find" | "improve" | "optimize" | "full";

export function stagesFor(target: Stage | "find+improve"): Stage[] {
    if (target === "full") return ["find", "full"];
    if (target === "find+improve") return ["find", "improve"];
    return [target];
}

export function nextPass(pass: OutputSwingPass, rows: readonly Parameters<typeof qualifiesAtOutputWait>[0][],
    waits: readonly number[], skipped: readonly number[]): {
        seen: number[]; next?: number | null; report?: OutputSwingReport;
    } {
    const placement = pass.limit.placement;
    if (rows.some(row => qualifiesAtOutputWait(row, pass.wait))) {
        return { seen: [...waits], report: { wait: pass.wait, placement, skipped: [...new Set(skipped)].sort((a, b) => a - b) } };
    }
    const seen = new Set(waits);
    const next = nextOutputSwingPass(pass, rows, seen);
    return { seen: [...seen], next, ...(next === null && { report: { wait: null, placement, skipped: [] } }) };
}
