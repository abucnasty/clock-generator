import { expect, test, vi } from "vitest";
import { sample } from "../../../tests/configs/circuit-two-chests";
import { parseConfigFromObject } from "../../config/config-browser";
import { openNativeAttempt, openNativeSession, useNativeSimulator } from "../../node";
import { invokeNode } from "../search/node-entry";
import { corePrepare, prepareOnlyCounts } from "./core-check";
import { currentRunBackend, installRunBackend, registerRunBackend, withInstalledTask, type TaskCounts } from "./run-backend";

test("the first prepare opens the native job once and both spans charge that job", () => {
    const config = parseConfigFromObject(sample());
    const previous = currentRunBackend();
    const releases: Array<() => void> = [];
    const open = vi.fn(() => { releases.push(openNativeSession()); });
    const reports: TaskCounts[] = [];
    installRunBackend(undefined);
    registerRunBackend(open);
    try {
        for (const asked of [1, 2]) {
            withInstalledTask(() => {
                corePrepare(config, false);
                expect(prepareOnlyCounts()).toMatchObject({ asked, answered: asked });
            }, snapshot => reports.push(snapshot));
            expect(prepareOnlyCounts()).toMatchObject({ asked, answered: asked });
        }
        expect(open).toHaveBeenCalledTimes(1);
        expect(reports.map(row => row.dispatches)).toEqual([1, 1]);
    } finally {
        for (const close of releases.reverse()) close();
        useNativeSimulator();
        installRunBackend(previous);
    }
});

test("a detached native task owns nested invocation without preparing another route", () => {
    useNativeSimulator();
    const attempt = openNativeAttempt();
    const request = vi.fn((): never => { throw new Error("duplicate preparation"); });
    const stop = new Error("ordinary refusal");
    const reports: TaskCounts[] = [];
    try {
        expect(() => attempt.run(() => invokeNode(request, () => { throw stop; }),
            snapshot => reports.push(snapshot))).toThrow(stop);
        expect(request).not.toHaveBeenCalled();
        expect(reports.map(row => row.dispatches)).toEqual([0]);
    } finally {
        attempt.close();
    }
});
