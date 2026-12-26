import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { assumptionsText, freeLaneDropText, modeledDetails, modeledStartText, phaseChecksText } from './modelAssumptions';

describe('assumptionsText', () => {
    const none = { count: 4, missing_type: 0, missing_quality: 0, automatic: 0 };

    it('says nothing was assumed when the build sets every type, quality and hand size', () => {
        expect(assumptionsText(none)).toBe('Inserter types, qualities and hand sizes are all set in your build; none were assumed.');
    });

    it('says what was assumed, and how many inserters it is for', () => {
        expect(assumptionsText({ ...none, missing_type: 2, missing_quality: 1, automatic: 3 }))
            .toBe('2 inserters have no type set, so stack inserter timing is assumed. 1 inserter has no quality set, so legendary timing is assumed. '
                + 'Hand sizes: 1 is set in your build, and 3 assume full research.');
        expect(assumptionsText({ ...none, automatic: 1 })).toBe('Hand sizes: 3 are set in your build, and 1 assumes full research.');
        expect(assumptionsText({ ...none, automatic: 4 })).toBe('Hand sizes: 4 assume full research.');
    });
});

describe('the model texts', () => {
    it('names the belt whose drop positions were not given', () => {
        expect(freeLaneDropText('Belt 1')).toBe('Where the output inserters drop onto Belt 1 was not given, so each is treated as dropping onto its own '
            + 'stretch of empty belt; two that share a belt in the game could get in each other\'s way.');
    });

    it('says how many other places in its window cycle the clock was tried from', () => {
        expect(phaseChecksText(12)).toBe('The clock was also tried from 11 other places in its window cycle. More starting states can be sampled separately.');
        expect(phaseChecksText(2)).toBe('The clock was also tried from 1 other place in its window cycle. More starting states can be sampled separately.');
        expect(phaseChecksText(1)).toBe('The clock was tried from one place in its window cycle. More starting states can be sampled separately.');
        expect(phaseChecksText(undefined)).toBe('How many other places in its window cycle the clock was tried from is unavailable.');
    });

    it('names a machine with a kick start or a set fuel by its kind and its recipe', () => {
        const machines = [{ id: 3, prototype: 'biochamber', recipe: { name: 'pentapod-egg', quality: 'normal' } }, { id: 4, prototype: 'biochamber', recipe: { name: 'pentapod-egg', quality: 'normal' } },
            { id: 5, prototype: 'biochamber', recipe: { name: 'agricultural-science-pack', quality: 'normal' } }];
        const assumptions = { machines, kickStarts: [{ machineId: 'machine:3', item: fixtureItem('pentapod-egg'), items: 84 }], outputDrops: [], overrides: undefined,
            machineFuel: [{ machineId: 5, fuel: fixtureItem('nutrients') }] };
        const words = (id: string) => ({ biochamber: 'Biochamber', 'pentapod-egg': 'Pentapod egg', 'agricultural-science-pack': 'Agricultural science pack',
            nutrients: 'Nutrients' } as Record<string, string>)[id] ?? id;
        expect(modeledDetails({ assumptions } as unknown as ClockAlternativeView, item => words(item.name), words)).toEqual([
            'The biochamber (machine 3) that makes pentapod egg gets a kick start of 84 pentapod egg. Losing those items is a separate recovery question.',
            'The biochamber that makes agricultural science pack: fuel nutrients.',
        ]);
        const before = { ...assumptions, machines: undefined };
        expect(modeledDetails({ assumptions: before } as unknown as ClockAlternativeView, item => words(item.name), words)[0]).toMatch(/^Machine 3 gets a kick start/);
    });
    it('names the belt and the inserters of an output drop by their items, from the names the engine carried', () => {
        const output_drops = [{ beltId: 1, inserterIds: [1, 2], mode: 'shared-lanes' as const }, { beltId: 2, inserterIds: [3], mode: 'free-lane' as const }];
        const entity_names = { 'belt:1': 'grenade belt', 'inserter:1': 'inserter (inserter 1) that drops grenade', 'inserter:2': 'inserter (inserter 2) that drops grenade',
            'belt:2': 'coal belt' };
        const assumptions = { kickStarts: [], outputDrops: output_drops, overrides: undefined, machineFuel: [], entityNames: entity_names };
        expect(modeledDetails({ assumptions } as unknown as ClockAlternativeView)).toEqual([
            'The grenade belt: the drop positions you gave are used to space the drops of the inserter (inserter 1) that drops grenade, '
                + 'the inserter (inserter 2) that drops grenade on the belt.',
            freeLaneDropText('the coal belt'),
        ]);
        // a view kept before the names were carried
        expect(modeledDetails({ assumptions: { ...assumptions, entityNames: undefined } } as unknown as ClockAlternativeView)[0]).toMatch(/^Belt 1: .* Inserter 1, Inserter 2 on the belt\.$/);
    });

    it.each([[9, 'all copies'], [1, 'all its inserters'], [0.5, 'all its inserters']])('says that the check ran the drops of a build of %s copies on the belt', (copies, dropping) => {
        const assumptions = { kickStarts: [], outputDrops: [{ beltId: 2, inserterIds: [1], mode: 'checked-belt' }], overrides: undefined, machineFuel: [] };
        expect(modeledDetails({ copies, assumptions } as unknown as ClockAlternativeView))
            .toEqual([`Belt 2: the drop positions in your build are used, and ${dropping} drop onto it together.`]);
    });

    it.each([
        [{ mode: 'partly-checked-belt', alone: [{ inserterId: 1 }] }, ['Belt 2: the drop positions in your build are used, except for Inserter 1, treated as dropping onto its own '
            + "stretch of empty belt; two that share a belt in the game could get in each other's way."]],
        [{ mode: 'partly-checked-belt', alone: [{ inserterId: 1, copies: [2] }, { inserterId: 3 }] }, ['Belt 2: the drop positions in your build are used, except for Inserter 1 of copy 2, '
            + "Inserter 3, treated as dropping onto their own stretches of empty belt; two that share a belt in the game could get in each other's way."]],
        [{ mode: 'alone-belt' }, ["Belt 2: each output inserter is treated as dropping onto its own stretch of empty belt; two that share a belt in the game could get in each other's way."]],
        [{ mode: 'unchecked-belt' }, []],
    ])('says of a belt only what the check ran: %j', (drops, texts) => {
        const assumptions = { kickStarts: [], outputDrops: [{ beltId: 2, inserterIds: [1, 3], ...drops }], overrides: undefined, machineFuel: [] };
        expect(modeledDetails({ copies: 2, assumptions } as unknown as ClockAlternativeView)).toEqual(texts);
    });

    it('says the run overrides only where there are some: an empty set says nothing', () => {
        const assumptions = { kickStarts: [], outputDrops: [], machineFuel: [] };
        expect(modeledDetails({ assumptions: { ...assumptions, overrides: {} } } as unknown as ClockAlternativeView)).toEqual([]);
        expect(modeledDetails({ assumptions: { ...assumptions, overrides: undefined } } as unknown as ClockAlternativeView)).toEqual([]);
        expect(modeledDetails({ assumptions: { ...assumptions, overrides: { terminal_swing_count: 3 } } } as unknown as ClockAlternativeView))
            .toEqual(['Explicit run overrides: {"terminal_swing_count":3}.']);
    });

    it('leaves the start out of the run overrides: modeledStartText says it', () => {
        const assumptions = { kickStarts: [], outputDrops: [], machineFuel: [] };
        expect(modeledDetails({ assumptions: { ...assumptions, overrides: { judged_start: 'cold' } } } as unknown as ClockAlternativeView)).toEqual([]);
        expect(modeledDetails({ assumptions: { ...assumptions, overrides: { judged_start: 'cold', kick_start_items: 2 } } } as unknown as ClockAlternativeView))
            .toEqual(['Explicit run overrides: {"kick_start_items":2}.']);
    });
});

describe('modeledStartText', () => {
    it('names the backpressure start, with the full supplies and machines it starts with, and never the cold start', () => {
        const text = modeledStartText('backpressure');
        expect(text.startsWith('Tested from the backpressure start: every machine and belt that can fill without the clock is full, the clock at its first tick.')).toBe(true);
        expect(text).not.toContain('cold');
    });

    it('names the cold start only for the cold start', () => {
        const text = modeledStartText('cold');
        expect(text.startsWith('Tested from a cold start: full input, empty machines and inserters, the clock at its first tick.')).toBe(true);
        expect(text).not.toContain('backpressure');
    });

    it('ends both with what the test does not promise', () => {
        for (const start of ['cold', 'backpressure'] as const) expect(modeledStartText(start)).toContain('they do not promise the setpoint in the first window cycle');
    });
});
