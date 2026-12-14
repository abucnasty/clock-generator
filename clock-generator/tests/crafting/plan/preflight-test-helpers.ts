import { installRunBackend } from "../../../src/crafting/plan/run-backend";

/** Record the typed refusal and whether preflight reached the simulator. */
export function capturePreflightRefusal(work: () => unknown): { error: unknown; asked: string[] } {
    const asked: string[] = [];
    installRunBackend({ core: { run: request => {
        asked.push(request);
        return JSON.stringify({ ok: false, refused: "test: a core that answers nothing", panic: false });
    } } });
    try {
        work();
    } catch (error) {
        return { error, asked };
    } finally {
        installRunBackend(undefined);
    }
    throw new Error("preflight did not refuse the input");
}
