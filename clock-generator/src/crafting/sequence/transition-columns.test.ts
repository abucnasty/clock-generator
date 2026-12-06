import { describe, expect, it } from "vitest";
import { DrillStatus, InserterStatus, MachineStatus } from "../../state/entity-status";
import { FactorioDrillState, FactorioInserterState, FactorioMachineState } from "../../state/factorio-state-names";
import { FACTORIO_STATE_NAMES, STATUS_NAMES, factorioStateCode, statusCode } from "../../state/status-codes";

describe("the status codes", () => {
    it("code every status and every Factorio state, each to its own name", () => {
        for (const status of [...Object.values(InserterStatus), ...Object.values(MachineStatus), ...Object.values(DrillStatus)]) {
            expect(STATUS_NAMES[statusCode(status)]).toBe(status);
        }
        for (const state of [...Object.values(FactorioInserterState), ...Object.values(FactorioMachineState), ...Object.values(FactorioDrillState)]) {
            expect(FACTORIO_STATE_NAMES[factorioStateCode(state)]).toBe(state);
        }
        expect(STATUS_NAMES.length).toBeLessThan(256);
        expect(FACTORIO_STATE_NAMES.length).toBeLessThan(256);
    });

    it("refuse a name they do not know", () => {
        expect(() => statusCode("SLEEPING")).toThrow();
        expect(() => factorioStateCode("sleeping")).toThrow();
    });
});
