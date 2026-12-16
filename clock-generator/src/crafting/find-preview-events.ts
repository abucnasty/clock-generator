import type { FindLaneCoverageWarning } from "./rank";

export interface FindPreviewId {
    run: string;
    pass: number;
    task: string;
    attempt: number;
    windows: string;
}

export type FindWithdrawal = "replaced" | "dropped" | "loop changed" | "export changed" | "deduplicated" | "stopped"
    | "stale worker" | "exception" | "shared losses" | "no recovery" | "start failed" | "checks incomplete" | "skipped";

export type FindPreviewIssued = { type: "issued"; id: FindPreviewId; copies: number; items_per_second: number; ticks: number | null };

export type FindPreviewEvent = FindPreviewIssued
    | { type: "coverage"; id: FindPreviewId; coverage_warning: FindLaneCoverageWarning[] }
    | { type: "withdrawn"; id: FindPreviewId; reason: FindWithdrawal }
    | { type: "promoted"; id: FindPreviewId; clock: string; ticks: number | null };

export type FindPreviewEntry = FindPreviewIssued & { reason?: FindWithdrawal; coverage_warning?: FindLaneCoverageWarning[] };

export function findPreviewKey(id: FindPreviewId): string {
    return JSON.stringify([id.run, id.pass, id.task, id.attempt, id.windows]);
}

export class FindPreviewTracker {
    private previews = new Map<string, FindPreviewEntry>();
    private lastWithdrawal: FindPreviewEntry | undefined;

    accept(event: FindPreviewEvent): void {
        const key = findPreviewKey(event.id);
        const entry = this.previews.get(key);
        if (event.type === "issued" && entry === undefined) this.previews.set(key, event);
        if (entry === undefined || entry.reason !== undefined) return;
        if (event.type === "coverage") this.previews.set(key, { ...entry, coverage_warning: event.coverage_warning });
        if (event.type === "withdrawn") {
            this.lastWithdrawal = { ...entry, reason: event.reason };
            this.previews.set(key, this.lastWithdrawal);
        }
        if (event.type === "promoted") this.previews.delete(key);
    }

    entries(): FindPreviewEntry[] {
        return [...this.previews.values()];
    }

    visible(showWithdrawal: boolean): FindPreviewEntry[] {
        const current = this.entries().reverse().find(preview => preview.reason === undefined);
        const row = current ?? (showWithdrawal ? this.lastWithdrawal : undefined);
        return row === undefined ? [] : [row];
    }
}

export interface FindConfirmation {
    clock: string;
    windows: string;
    ticks: number | null;
}
