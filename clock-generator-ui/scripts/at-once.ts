export interface Step {
    name: string;
    /** The step that has to end first */
    after?: string;
    run(): Promise<void>;
}

/** Runs the steps in their order, at most `limit` side by side. A free place takes the first step that may start. */
export async function atOnce(steps: readonly Step[], limit: number): Promise<void> {
    const waiting = [...steps];
    const ended = new Set<string>();
    const running = new Set<Promise<void>>();
    while (waiting.length > 0 || running.size > 0) {
        const next = running.size < limit ? waiting.findIndex(step => step.after === undefined || ended.has(step.after)) : -1;
        if (next >= 0) {
            const [step] = waiting.splice(next, 1);
            const run: Promise<void> = step.run().then(() => {
                ended.add(step.name);
                running.delete(run);
            });
            running.add(run);
        } else if (running.size > 0) {
            await Promise.race(running);
        } else {
            throw new Error(`Steps that never start: ${waiting.map(step => step.name).join(', ')}`);
        }
    }
}
