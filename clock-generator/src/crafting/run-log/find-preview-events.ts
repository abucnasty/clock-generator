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
    | { type: "withdrawn"; id: FindPreviewId; reason: FindWithdrawal }
    | { type: "promoted"; id: FindPreviewId; clock: string; ticks: number | null };

export type FindPreviewEntry = FindPreviewIssued & { reason?: FindWithdrawal };

export function findPreviewKey(id: FindPreviewId): string {
    return JSON.stringify([id.run, id.pass, id.task, id.attempt, id.windows]);
}

export class FindPreviewTracker {
    private previews = new Map<string, FindPreviewEntry>();
    private last_withdrawal: FindPreviewEntry | undefined;

    accept(event: FindPreviewEvent): void {
        const key = findPreviewKey(event.id);
        const entry = this.previews.get(key);
        if (event.type === "issued" && entry === undefined) this.previews.set(key, event);
        if (entry === undefined || entry.reason !== undefined) return;
        if (event.type === "withdrawn") {
            this.last_withdrawal = { ...entry, reason: event.reason };
            this.previews.set(key, this.last_withdrawal);
        }
        if (event.type === "promoted") this.previews.delete(key);
    }

    entries(): FindPreviewEntry[] {
        return [...this.previews.values()];
    }

    visible(show_withdrawal: boolean): FindPreviewEntry[] {
        const current = this.entries().reverse().find(preview => preview.reason === undefined);
        const row = current ?? (show_withdrawal ? this.last_withdrawal : undefined);
        return row === undefined ? [] : [row];
    }
}

export interface FindConfirmation {
    slot?: { id: string; index: number };
    pass?: number | null;
    clock: string;
    windows: string;
    ticks: number | null;
}
