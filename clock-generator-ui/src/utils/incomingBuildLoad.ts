/** Delay before showing the visible toolbar loading status so instant loads do not flicker. */
export const LOADING_INDICATOR_DELAY_MS = 150;

/**
 * Shared tracker for asynchronous incoming build loads (examples, files, pastes, saved-build switches).
 * Each load receives an idempotent `end()` handle so superseded, failed, cancelled, or overlapping loads
 * always release cleanly without wedging the workflow buttons.
 */
export class IncomingBuildLoads {
    private next_id = 0;
    private readonly active_ids = new Set<number>();
    private readonly onChange?: (active: boolean) => void;

    constructor(onChange?: (active: boolean) => void) {
        this.onChange = onChange;
    }

    get active(): boolean {
        return this.active_ids.size > 0;
    }

    begin(): () => void {
        const was_active = this.active_ids.size > 0;
        const id = ++this.next_id;
        this.active_ids.add(id);
        if (!was_active) this.onChange?.(true);
        let ended = false;
        return () => {
            if (ended) return;
            ended = true;
            if (!this.active_ids.delete(id)) return;
            if (this.active_ids.size === 0) this.onChange?.(false);
        };
    }

    clear(): void {
        if (this.active_ids.size === 0) return;
        this.active_ids.clear();
        this.onChange?.(false);
    }
}
