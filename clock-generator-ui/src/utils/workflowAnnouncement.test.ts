import { describe, expect, it } from 'vitest';
import { ANNOUNCEMENTS, workflowAnnouncement, type WorkflowSnapshot } from './workflowAnnouncement';

const shown: WorkflowSnapshot = {
    check_status: 'valid', checked_for_generate: true, is_loading: false, failed: false, has_blueprint: true,
    selected_label: 'Takt Batches', selected_id: 'takt', selection_quiet: false, stop: null, restored_id: 0, pick_gone: null,
};
const nothing = { has_blueprint: false, selected_label: null, selected_id: null };
const running: WorkflowSnapshot = { ...shown, is_loading: true };
const REPLACED = 'Pitch Pickups, the clock you picked, is no longer in the list, so the recommended clock is selected.';
const REPLACED_FIRST = 'Pitch Pickups, the clock you picked, is no longer in the list, so the first clock is selected.';
const UNSELECTED = 'Pitch Pickups, the clock you picked, is no longer in the list. Pick another clock.';
const lost = { pick_gone: 'Pitch Pickups' };

describe('a lost pick', () => {
    it.each([
        ['the recommended clock is selected', {}, REPLACED],
        ['the recommended clock has no blueprint', { has_blueprint: false }, REPLACED],
        ['a non-recommended first clock is selected', { selected_recommended: false }, REPLACED_FIRST],
        ['no clock is selected', nothing, UNSELECTED],
    ])('is announced at the end of a run when %s', (_, state, text) => {
        expect(workflowAnnouncement(running, { ...shown, ...state, ...lost })).toBe(text);
    });

    it.each([
        ['the recommended clock is selected', {}, REPLACED],
        ['the recommended clock has no blueprint', { has_blueprint: false }, REPLACED],
        ['no clock is selected', nothing, UNSELECTED],
    ])('is announced after the return of kept results when %s', (_, state, text) => {
        expect(workflowAnnouncement({ ...shown, ...nothing }, { ...shown, ...state, ...lost, restored_id: 1 }))
            .toBe(`Your clocks for this build are back. ${text}`);
    });

    it('leaves a failed run to its error and a stopped run to its own announcement', () => {
        expect(workflowAnnouncement(running, { ...shown, ...lost, failed: true })).toBeNull();
        expect(workflowAnnouncement(running, { ...shown, ...lost, stop: { id: 1, kept: 'partial' } })).toBe(ANNOUNCEMENTS.stoppedPartial);
    });
});

it('keeps the announcements of a run and of kept results without a lost pick', () => {
    expect(workflowAnnouncement(running, shown)).toBe('Finished generating. Selected clock: Takt Batches.');
    expect(workflowAnnouncement(running, { ...shown, ...nothing })).toBeNull();
    expect(workflowAnnouncement({ ...shown, ...nothing }, { ...shown, restored_id: 1 }))
        .toBe('Your clocks for this build are back. Selected clock: Takt Batches.');
    expect(workflowAnnouncement({ ...shown, ...nothing }, { ...shown, ...nothing, restored_id: 1 })).toBeNull();
});
