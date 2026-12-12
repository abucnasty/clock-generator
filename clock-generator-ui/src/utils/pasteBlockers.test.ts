import { describe, expect, it } from 'vitest';
import { pasteBlockers, type PasteState } from './pasteBlockers';

const crossing = { ownerType: 'inserter', ownerId: 1, slot: 'source', endpointType: 'machine', endpointId: 1, direction: 'incoming-to-retained', destinationExists: false };
const state = (more: Partial<PasteState> = {}): PasteState => ({
    preview: { counts: [{ replacing: true }], crossings: [], geometryProblem: null }, writesSetpoint: false, blueprint: { questions: 0, failed: false, asking: false }, acknowledged: false, ...more,
});

describe('the causes that keep Import off', () => {
    it('gives the crossing of a split\'s candidate where the paste\'s own preview has none', () => {
        const candidate = { counts: [{ replacing: true }], crossings: [crossing], geometryProblem: null };
        expect(pasteBlockers(state()).map(cause => cause.code)).toEqual([]);
        expect(pasteBlockers(state({ preview: candidate })).map(cause => cause.code)).toEqual(['crossings']);
        expect(pasteBlockers(state({ preview: candidate, acknowledged: true }))).toEqual([]);
    });

    it('lists every condition in order, the ask still out as progress', () => {
        const all = state({ preview: { counts: [{ replacing: false }], crossings: [crossing], geometryProblem: 'Inserter 1 has an imported drop position.' },
            blueprint: { questions: 2, failed: true, asking: true } });
        expect(pasteBlockers(all).map(cause => [cause.code, cause.progress])).toEqual([
            ['failed', false], ['questions', false], ['asking', true], ['geometry', false], ['crossings', false], ['nothing', false],
        ]);
        expect(pasteBlockers(all)[1].text).toBe('Answer the 2 questions below.');
    });

    it('has no blueprint causes for a paste that is not a blueprint, and counts a setpoint as work', () => {
        expect(pasteBlockers(state({ blueprint: null, preview: { counts: [{ replacing: false }], crossings: [], geometryProblem: null }, writesSetpoint: true }))).toEqual([]);
    });

    it('keeps the product choice and open questions even after crossings are acknowledged', () => {
        const preview = { counts: [{ replacing: true }], crossings: [crossing], geometryProblem: null };
        const blueprint = { questions: 1, failed: false, asking: false, choosingProduct: 'blueprint' as const };
        expect(pasteBlockers(state({ preview, blueprint, acknowledged: true, writesSetpoint: true })).map(cause => cause.code))
            .toEqual(['questions', 'product']);
    });
});
