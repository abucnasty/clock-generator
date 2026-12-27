import { expect, it } from 'vitest';
import { selectedClockView } from './lowerCounts';

const clock = (wake_ups: number) => ({ id: 'coordinated_sources', blueprintString: `blueprint ${wake_ups}`, assessment: { wake_ups_per_minute: wake_ups } });
const reply = (task_id: string, run: object | null, more: object = {}) => ({ type: 'task-completed', taskId: task_id, run, ...more });
const searched = reply('per-branch', { alternatives: [clock(7)] });

it('gives the clock with its close windows merged where the planner selected that one', () => {
    const neighbours = [{ alternatives: [clock(9)] }, { alternatives: [clock(6.5)], merged_windows: { 0: clock(6) } }];
    expect(selectedClockView([searched, reply('neighbour-clocks', null, { neighbours })], clock(6))).toEqual(clock(6));
});

it('gives the clock from before the tightening where the longer check refused the tightened one and the second tightening made none', () => {
    const replies = [searched, reply('tighten-selected', { alternatives: [clock(5)] }), reply('check-selected', null), reply('tighten-selected', null)];
    expect(selectedClockView(replies, clock(7))).toEqual(clock(7));
});

it('gives the clock of the second tightening where the longer check refused the first', () => {
    const replies = [searched, reply('tighten-selected', { alternatives: [clock(5)] }), reply('tighten-selected', { alternatives: [clock(6)] })];
    expect(selectedClockView(replies, clock(6))).toEqual(clock(6));
});

it('refuses a selected clock that no reply has', () => {
    expect(() => selectedClockView([searched], clock(5))).toThrow('No reply of the worker has the selected clock coordinated_sources');
});
