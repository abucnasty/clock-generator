import { describe, expect, it } from 'vitest';
import { canUseCommand, canUseTool, WIDE_ONLY_COMMANDS } from './narrow';

describe('narrow-screen command list', () => {
    it('blocks every wide-only command below md and allows all of them at md and wider', () => {
        for (const command of WIDE_ONLY_COMMANDS) {
            expect(canUseCommand(command, true), command).toBe(false);
            expect(canUseCommand(command, false), command).toBe(true);
        }
    });

    it('maps add, place, move and copy tools to the same command list', () => {
        expect(canUseTool({ key: 'custom-add', adds: true }, true)).toBe(false);
        expect(canUseTool('place:assembling-machine-3', true)).toBe(false);
        expect(canUseTool('place:transport-belt', true)).toBe(false);
        expect(canUseTool('move', true)).toBe(false);
        expect(canUseTool('copy', true)).toBe(false);
        expect(canUseTool('move', false)).toBe(true);
        expect(canUseTool('copy', false)).toBe(true);
        expect(canUseTool('place:transport-belt', false)).toBe(true);
    });
});
