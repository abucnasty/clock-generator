import { describe, expect, it } from 'vitest';
import { regionSearchIsNeeded, type ClockRanking } from './search';
import { outputSwingRanking, type OutputSwingPass } from './output-swing-pass';

const stable: ClockRanking = {
    meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: 8, window_count: 1,
};
const run = (ranking: ClockRanking, id = 'ordinary') => ({ signature: id, alternatives: [{ id, label: id, ranking }] });

describe('whether the region search is needed', () => {
    it.each([8, 0])('defers a selected stable clock with %i counted wakeups', count => {
        expect(regionSearchIsNeeded([run({ ...stable, wake_ups_per_minute: count })], clock => clock.ranking, false)).toBe(false);
    });

    it.each([null, Infinity, NaN])('runs when the selected stable clock has cost %s', count => {
        expect(regionSearchIsNeeded([run({ ...stable, wake_ups_per_minute: count })], clock => clock.ranking, false)).toBe(true);
    });

    it('runs with no ordinary selected stable clock or when requested explicitly', () => {
        expect(regionSearchIsNeeded([], () => stable, false)).toBe(true);
        expect(regionSearchIsNeeded([run({ ...stable, meets_target_rate: false }, 'short_period')], clock => clock.ranking, false)).toBe(true);
        expect(regionSearchIsNeeded([run(stable)], clock => clock.ranking, true)).toBe(true);
    });

    it('uses the active output wait when deciding whether a counted clock qualifies', () => {
        const clock = { id: 'ordinary', label: 'Ordinary', verdict: 'stable', ranking: stable, judged_output_wait: 25 };
        const runs = [{ signature: 'ordinary', alternatives: [clock] }];
        const limit: OutputSwingPass['limit'] = { through_count: 1, swing_ticks: 100, wait: 25,
            placement: { belt: 1, tiles: 1, sender: 'a', receiver: 'b', copy: 1, upstream_copy: 1 } };
        expect(regionSearchIsNeeded(runs, candidate => outputSwingRanking(candidate, { limit, wait: 0 }), false)).toBe(true);
        expect(regionSearchIsNeeded(runs, candidate => outputSwingRanking(candidate, { limit, wait: 25 }), false)).toBe(false);
    });
});
