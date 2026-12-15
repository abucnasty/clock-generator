import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { describe, expect, it } from 'vitest';
import { FactorioDataService } from 'clock-generator/browser';
import { beltGeometryEditProblem, effectiveInserterStackSize, inserterTimingLabels } from './inserterMetadata';
import type { BeltFormData } from './configForm/formData';

FactorioDataService.initialize(JSON.parse(factorioData));

describe('inserter metadata and Automatic stack size', () => {
    it('allows a belt with imported drops to keep equivalent lane items', () => {
        const belt = {
            id: 1, type: 'turbo-transport-belt', lanes: [
                { ingredient: { name: 'iron-plate', quality: 'uncommon' }, stack_size: 4 },
                { ingredient: null, stack_size: 4 },
            ],
        } as unknown as BeltFormData;
        const inserters = [{ sink: { type: 'belt' as const, id: 1, drop: { position: 3 } } }];
        expect(beltGeometryEditProblem(inserters, belt, { lanes: structuredClone(belt.lanes) })).toBeNull();
    });

    it('matches the engine hand capacity for each inserter prototype', () => {
        for (const prototype of ['stack-inserter', 'bulk-inserter', 'fast-inserter', 'long-handed-inserter', 'inserter']) {
            const spec = FactorioDataService.findInserterOrThrow(prototype);
            const research = FactorioDataService.inserterResearch();
            const expected = 1 + (spec.stack_size_bonus ?? 0)
                + (spec.bulk ? research.bulk_inserter_capacity_bonus : research.inserter_stack_size_bonus);
            expect(effectiveInserterStackSize({ prototype })).toBe(expected);
        }
    });
    it('uses default stack capacity only when type is missing, and preserves explicit overrides', () => {
        expect(effectiveInserterStackSize({})).toBe(16);
        expect(effectiveInserterStackSize({ prototype: 'bulk-inserter' })).toBe(12);
        expect(effectiveInserterStackSize({ prototype: 'fast-inserter' })).toBe(4);
        expect(effectiveInserterStackSize({ prototype: 'bulk-inserter', stack_size: 16 })).toBe(16);
        expect(effectiveInserterStackSize({ prototype: 'unrecognized' })).toBeNaN();
        expect(effectiveInserterStackSize({ prototype: 'burner-inserter' })).toBeNaN();
    });
    it('shows read-only imported details with the engine defaults when they are missing', () => {
        expect(inserterTimingLabels({ prototype: 'bulk-inserter', quality: 'normal' }, () => 'Bulk inserter')).toEqual({ type: 'Bulk inserter', quality: 'Normal quality' });
        expect(inserterTimingLabels({}, id => id)).toEqual({ type: 'Stack inserter', quality: 'Legendary quality' });
    });
});

it('uses the game’s spelling in inserter timing labels', () => {
    const labels = inserterTimingLabels({ prototype: 'long-handed-inserter', quality: 'rare' }, () => 'Long-handed inserter');
    expect(labels).toEqual({ type: 'Long-handed inserter', quality: 'Rare quality' });
});

it('keeps a readable timing label for a quality ID outside the picker', () => {
    const labels = inserterTimingLabels({ quality: 'very-rare' }, id => id);
    expect(labels.quality).toBe('Very rare quality');
});
