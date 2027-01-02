import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { build } from '../../test/fixtures';
import { formDataToConfig } from './configMapping';
import { updateOverrides, updateSetpoint } from './edits';
import { createDefaultConfig } from './formData';
import { removeFilterSlot, setFilterSlot, usesAutomaticFilters, usesBlacklist } from '../inserterFilters';

describe('target output', () => {
    it('sets one field, and leaves an optional one, the gap between copies, out when it is cleared', () => {
        const set = updateSetpoint(updateSetpoint(createDefaultConfig(), 'item', fixtureItem('iron-gear-wheel')), 'copy_offset', { x: -12, y: 0 });
        expect(set.setpoint).toEqual({ item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1, copy_offset: { x: -12, y: 0 } });
        const cleared = updateSetpoint(set, 'copy_offset', undefined);
        expect(cleared.setpoint).toEqual({ item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1 });
        expect('copy_offset' in cleared.setpoint).toBe(false);
    });

    it('omits counts when set to made, and clears a fluid item when switching to destroyed', () => {
        const fluid = updateSetpoint(createDefaultConfig(), 'item', fixtureItem('molten-iron'));
        const destroyed = updateSetpoint(fluid, 'counts', 'destroyed');
        expect(destroyed.setpoint).toEqual({ item: null, items_per_second: 1, copies: 1, counts: 'destroyed' });
        const made = updateSetpoint(destroyed, 'counts', 'made');
        expect('counts' in made.setpoint).toBe(false);
    });
});

describe('overrides', () => {
    it('sets an override and drops the overrides once none is left', () => {
        const config = updateOverrides(createDefaultConfig(), 'terminal_swing_count', 3);
        expect(config.overrides).toEqual({ terminal_swing_count: 3 });
        expect('overrides' in updateOverrides(config, 'terminal_swing_count', undefined)).toBe(false);
    });

    it('carries the start a build is judged from into the config the engine reads, and takes it out again', () => {
        const cold = updateOverrides(build(), 'judged_start', 'cold');
        expect(formDataToConfig(cold).overrides).toEqual({ judged_start: 'cold' });
        const back = updateOverrides(cold, 'judged_start', undefined);
        expect(formDataToConfig(back).overrides).toBeUndefined();
    });
});

describe('inserter filter edits', () => {
    it('starts from the automatic list, preserving the other items and never making holes', () => {
        expect(removeFilterSlot(undefined, [fixtureItem('a'), fixtureItem('b'), fixtureItem('c')], 1)).toEqual({ filters: [{ name: 'a', quality: 'normal' }, { name: 'c', quality: 'normal' }], becameExplicit: true });
        expect(setFilterSlot(undefined, [fixtureItem('a'), fixtureItem('b'), fixtureItem('c')], 2, fixtureItem('x'))).toEqual({ filters: [{ name: 'a', quality: 'normal' }, { name: 'b', quality: 'normal' }, { name: 'x', quality: 'normal' }], becameExplicit: true });
        expect(setFilterSlot(undefined, [], 0, fixtureItem('x'))).toEqual({ filters: [{ name: 'x', quality: 'normal' }], becameExplicit: true });
        expect(setFilterSlot(undefined, [fixtureItem('a')], 4, fixtureItem('x'))).toEqual({ filters: [{ name: 'a', quality: 'normal' }, { name: 'x', quality: 'normal' }], becameExplicit: true });
        expect(setFilterSlot(undefined, [fixtureItem('a'), fixtureItem('b')], 2, fixtureItem('x'))).toEqual({ filters: [{ name: 'a', quality: 'normal' }, { name: 'b', quality: 'normal' }, { name: 'x', quality: 'normal' }], becameExplicit: true });
        expect(setFilterSlot([], [fixtureItem('a'), fixtureItem('b')], 0, fixtureItem('x'))).toEqual({ filters: [{ name: 'x', quality: 'normal' }, { name: 'b', quality: 'normal' }], becameExplicit: true });
        expect(removeFilterSlot(undefined, [fixtureItem('a')], 0)).toEqual({ filters: undefined, becameExplicit: false });
    });

    it('edits explicit lists without mutating them and returns empty lists to Automatic', () => {
        const filters = [fixtureItem('a')];
        expect(setFilterSlot(filters, [fixtureItem('b')], 1, fixtureItem('x'))).toEqual({ filters: [{ name: 'a', quality: 'normal' }, { name: 'x', quality: 'normal' }], becameExplicit: false });
        expect(filters).toEqual([fixtureItem('a')]);
        expect(removeFilterSlot(filters, [fixtureItem('b')], 0)).toEqual({ filters: undefined, becameExplicit: false });
        const sparse = [fixtureItem('a')];
        sparse.length = 3;
        expect(setFilterSlot(sparse, [], 0, fixtureItem('x'))).toEqual({ filters: [{ name: 'x', quality: 'normal' }], becameExplicit: false });
        expect(setFilterSlot([fixtureItem('a')], [fixtureItem('b')], 0, fixtureItem('x'))).toEqual({ filters: [{ name: 'x', quality: 'normal' }], becameExplicit: false });
        expect(removeFilterSlot([fixtureItem('a'), fixtureItem('b')], [], 1)).toEqual({ filters: [{ name: 'a', quality: 'normal' }], becameExplicit: false });
        expect(removeFilterSlot([fixtureItem('a'), fixtureItem('x')], [fixtureItem('b')], 1)).toEqual({ filters: [{ name: 'a', quality: 'normal' }], becameExplicit: false });
        expect(usesAutomaticFilters(undefined)).toBe(true);
        expect(usesAutomaticFilters([])).toBe(true);
        expect(usesAutomaticFilters([fixtureItem('a')])).toBe(false);
    });

    it('tells a captured blacklist apart, which only matters while it names items', () => {
        expect(usesBlacklist({ filters: [fixtureItem('a')], filter_mode: 'blacklist' })).toBe(true);
        expect(usesBlacklist({ filters: [fixtureItem('a')], filter_mode: 'whitelist' })).toBe(false);
        expect(usesBlacklist({ filters: [fixtureItem('a')] })).toBe(false);
        expect(usesBlacklist({ filters: undefined, filter_mode: 'blacklist' })).toBe(false);
    });
});
