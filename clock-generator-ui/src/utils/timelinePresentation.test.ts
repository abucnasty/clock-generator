import { expect, it } from 'vitest';
import { timelineStateLabel, timelineStateStyle } from './timelinePresentation';
it('uses calm state names and non-color cues consistently', () => {
    expect(timelineStateLabel('item_ingredient_shortage')).toBe('Waiting for ingredients');
    expect(timelineStateLabel('full_output')).toBe('Output buffer full');
    expect(timelineStateLabel('WORKING')).toBe('Working');
    expect(timelineStateStyle('item_ingredient_shortage').pattern).toBe('dots');
    expect(timelineStateStyle('full_output').pattern).toBe('dots');
    expect(timelineStateStyle('working').pattern).toBe('solid');
});
it('distinguishes an empty source from waiting to fill a hand by both hue and pattern', () => {
    const source = timelineStateStyle('waiting_for_source_items');
    const more = timelineStateStyle('waiting_for_more_items');
    expect(source.color).not.toBe(more.color);
    expect(source.pattern).not.toBe(more.pattern);
    expect(timelineStateStyle('WAITING_FOR_MORE_ITEMS')).toEqual(more);
});
it('keeps every distinct recorded state visually identifiable when shown together', () => {
    const states = ['working', 'waiting_for_source_items', 'waiting_for_more_items', 'item_ingredient_shortage',
        'no_fuel', 'full_output', 'waiting_for_space_in_destination', 'disabled_by_control_behavior'];
    const cues = states.map(state => {
        const { color, pattern } = timelineStateStyle(state);
        return `${color}/${pattern}`;
    });
    expect(new Set(cues).size).toBe(states.length);
    expect(timelineStateStyle('disabled')).toEqual(timelineStateStyle('disabled_by_control_behavior'));
});
it.each(['disabled', 'disabled_by_control_behavior'])('stripes %s horizontally while working stays solid', state => {
    expect(timelineStateStyle(state).pattern).toBe('horizontal');
    expect(timelineStateStyle('working').pattern).toBe('solid');
});
