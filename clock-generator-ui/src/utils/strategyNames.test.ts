import { describe, expect, it } from 'vitest';
import { routerRowOf, settingChipsOf } from 'clock-generator/light';
import type { ClockRouting, ClockSettings, ClockStrategy, StrategyId, TuningMethod } from 'clock-generator/browser';
import { glossaryWithFocus } from './glossary';
import { CHIP_SEPARATOR, clockChipsOf, distinctionsOf, familyCopyOf, fullClockName, pendingClockName, strategyNameOf, type NamedClock } from './strategyNames';

const STRATEGIES: StrategyId[] = ['takt_batches', 'round_robin_polling', 'euclidean_swings', 'time_division_windows', 'time_study_windows', 'moved_output_swing',
    'phase_shifted_batch', 'pitch_pickups', 'exhaust', 'backward_scheduling'];

const plain = (output_swings = 2): ClockSettings => ({ output_count: { kind: 'output_swings', count: output_swings }, window_cycle: [], belt_pickups: [] });
const strategy = (id: StrategyId, tuning_method: TuningMethod = 'calculated', settings: ClockSettings = plain()): ClockStrategy =>
    ({ id, tuning_method, settings, output_swings: settings.output_count.count, routing: { router: 'direct' } });
const coordinatedSources = (sources: ClockRouting['sources'] = []): ClockStrategy =>
    ({ id: null, tuning_method: null, settings: plain(), output_swings: 2, routing: { router: 'coordinated_sources', sources } });
/** The words of the output-count chip, read from the catalog (the tests do not pin them) */
const swingsChip = (count = 2, kind: 'output_swings' | 'hands_brought_in' = 'output_swings') => settingChipsOf({ ...plain(), output_count: { kind, count } })[0].label;
const labels = (value: NamedClock) => clockChipsOf(value).map(chip => chip.label);
const clock = (extra: Partial<NamedClock> = {}): NamedClock => ({ label: 'Engine label', strategy: strategy('takt_batches'), evenOutputSwings: 2, ...extra });

describe('the definitions on the page', () => {
    const { rest } = glossaryWithFocus([]);
    const definitionOf = (id: string) => rest.find(entry => entry.id === id)!.definition;

    it('say that observed windows come from a planning run, as the glossary defines it', () => {
        expect(clockChipsOf(clock({ strategy: strategy('takt_batches', 'observed') })).find(chip => chip.id === 'tuning_method')!.line).toBe('Windows drawn around what a simulator run of the build moves.');
        expect(definitionOf('tuning_method')).toContain('Observed: around what a simulator run of your build moves.');
        expect(definitionOf('planning_run')).toBeTruthy();
    });

    it('say that Coordinated Sources can use a shorter window cycle than the recommended clock\'s', () => {
        const sentence = 'All sources use one period: that of the recommended clock, or a shorter one of another stable clock.';
        expect(definitionOf('coordinated_sources')).toContain(sentence);
        expect(routerRowOf('coordinated_sources').definition).toContain(sentence);
    });
});

describe('strategyNameOf and familyCopyOf', () => {
    it('names a clock by the catalog row of its strategy', () => {
        expect(strategyNameOf(clock())).toBe('Takt Batches');
        expect(strategyNameOf(clock({ strategy: strategy('takt_batches', 'observed') }))).toBe('Takt Batches');
        expect(strategyNameOf(clock({ strategy: strategy('round_robin_polling') }))).toBe('Round-Robin Polling');
        expect(strategyNameOf(clock({ strategy: strategy('phase_shifted_batch', 'observed') }))).toBe('Phase-Shifted Batch');
        expect(familyCopyOf(clock({ strategy: strategy('exhaust') }))?.name).toBe('Exhaust');
    });

    it('names a Coordinated Sources clock by its router', () => {
        const coordinated = clock({ strategy: coordinatedSources() });
        expect(strategyNameOf(coordinated)).toBe('Coordinated Sources');
        expect(familyCopyOf(coordinated)?.line).toContain('own enable windows');
    });

    it('shows no Direct chip on a clock that follows one strategy', () => {
        expect(labels(clock())).not.toContain('Direct');
    });

    it('names a clock kept before the strategy was carried by its engine label, with no chips', () => {
        const kept = { label: 'Batched swings: 2 output swings per cycle' };
        expect(strategyNameOf(kept)).toBe(kept.label);
        expect(familyCopyOf(kept)).toBeNull();
        expect(clockChipsOf(kept)).toEqual([]);
        expect(fullClockName(kept)).toBe(kept.label);
    });

    it('reads a name, a line, a definition and a practice from the catalog for every strategy, and no old name', () => {
        for (const id of STRATEGIES) {
            const row = familyCopyOf(clock({ strategy: strategy(id) }));
            expect(row).not.toBeNull();
            for (const text of [row?.name, row?.line, row?.definition, row?.practice]) expect(text?.length).toBeGreaterThan(0);
            expect(JSON.stringify(row)).not.toMatch(/Batched swings|Small batches|Observed windows|Even hands|Shifted swings|Coordinated signal|wake-up|wake window|target output/i);
        }
    });
});

describe('the tuning method and selection chips', () => {
    it('come first after the name, with a tooltip each', () => {
        const chips = clockChipsOf(clock());
        expect(chips.map(chip => [chip.id, chip.label])).toEqual([['tuning_method', 'calculated'], ['selection', 'one version'], ['output_count:output_swings', swingsChip()]]);
        expect(chips[0].line).toContain('calculated from the build');
        expect(chips[1].line.length).toBeGreaterThan(0);
    });

    it('distinguishes the tuning and selection chips across strategy families', () => {
        expect(labels(clock())).toContain('calculated');
        expect(labels(clock({ strategy: strategy('takt_batches', 'observed') }))).toContain('observed');

        expect(labels(clock({ strategy: strategy('pitch_pickups', 'observed') }))).toEqual(['observed', 'found by search', swingsChip()]);

        expect(labels(clock({ strategy: strategy('round_robin_polling') }))).toEqual(['calculated', 'best of several versions', swingsChip()]);
        expect(labels(clock({ strategy: coordinatedSources() }))).toEqual(['best of several versions', swingsChip()]);
    });
});

describe('the chips of the settings', () => {
    it('labels the output count in swings or brought-in hands', () => {
        expect(labels(clock())).toContain(swingsChip());
        expect(labels(clock({ evenOutputSwings: 1, strategy: strategy('takt_batches', 'calculated', plain(1)) }))).toContain(swingsChip(1));

        const settings: ClockSettings = { ...plain(), output_count: { kind: 'hands_brought_in', count: 3 } };
        expect(labels(clock({ evenOutputSwings: 3, strategy: strategy('time_division_windows', 'calculated', settings) }))).toContain(swingsChip(3, 'hands_brought_in'));
    });

    it('say the ticks a rounded clock is rounded to, and how fast it runs', () => {
        const rounded = (runs_fast: number) => clock({ strategy: strategy('takt_batches', 'calculated', { ...plain(), window_cycle: [{ kind: 'rounded_clock', window_cycle_ticks: 600, runs_fast }] }) });
        expect(labels(rounded(0.0002)).slice(2)).toEqual([swingsChip(), 'rounded to 600 ticks, 0.02% fast']);
        expect(labels(rounded(0.000001))[3]).toBe('rounded to 600 ticks, under 0.01% fast');
    });

    it('have a label and a line for every value the engine can carry', () => {
        const settings: ClockSettings = {
            output_count: { kind: 'output_swings', count: 2 },
            window_cycle: [{ kind: 'shorter_window_cycle' }, { kind: 'harmonic_window_cycle' }, { kind: 'subtick_clock' }, { kind: 'rounded_clock', window_cycle_ticks: 1199, runs_fast: 0.0008 }],
            shared_windows: 'window_a_swing', loops: 'loop_windows', drill_windows: 'a_tick_longer', belt_pickups: ['counted_from_entry', 'room_for_a_hand_of_fuel'],
        };
        const chips = clockChipsOf(clock({ strategy: strategy('takt_batches', 'calculated', settings) }));
        expect(chips.map(chip => chip.id)).toEqual(['tuning_method', 'selection', 'output_count:output_swings', 'window_cycle:shorter_window_cycle',
            'window_cycle:harmonic_window_cycle', 'window_cycle:subtick_clock', 'window_cycle:rounded_clock', 'shared_windows:window_a_swing', 'loops:loop_windows',
            'drill_windows:a_tick_longer', 'belt_pickups:counted_from_entry', 'belt_pickups:room_for_a_hand_of_fuel']);
        for (const chip of chips) {
            expect(chip.label.length).toBeGreaterThan(0);
            expect(chip.line.length, chip.id).toBeGreaterThan(0);
            expect(chip.label + chip.line).not.toMatch(/wake-up|window cycle|output cycle|whole swings only/i);
        }
        const others = clockChipsOf(clock({ strategy: strategy('takt_batches', 'calculated', { ...plain(), shared_windows: 'shared_enable_windows', loops: 'loop_exits_only' }) }));
        expect(others.slice(2).map(chip => [chip.id, chip.line.length > 0])).toEqual([['output_count:output_swings', true], ['shared_windows:shared_enable_windows', true], ['loops:loop_exits_only', true]]);
        const metered = clockChipsOf(clock({ strategy: strategy('round_robin_polling', 'calculated', { ...plain(), shared_windows: 'metered_takers' }) })).slice(3);
        expect(metered.map(chip => [chip.id, chip.label])).toEqual([['shared_windows:metered_takers', 'metered takers, the rest always enabled']]);
        expect(metered[0].line.length).toBeGreaterThan(0);
        expect(metered[0].label + metered[0].line).not.toMatch(/wake-up|window cycle|output cycle|whole swings only/i);
    });

    it('cite a source for the harmonic window cycle, the kanban latch and the split-time controller', () => {
        const harmonic = clockChipsOf(clock({ strategy: strategy('takt_batches', 'calculated', { ...plain(), window_cycle: [{ kind: 'harmonic_window_cycle' }] }) }))[3];
        expect(harmonic.line).toContain('Spectral Audio Signal Processing');
        const kanban = clockChipsOf(clock({ strategy: strategy('takt_batches', 'calculated', { ...plain(), loops: 'loop_windows' }) }))[3];
        expect(kanban.line).toContain('hysteresis');
        expect(familyCopyOf(clock({ strategy: strategy('euclidean_swings', 'observed') }))?.practice).toContain('split-time controller');
    });

});

describe('fullClockName', () => {
    it('joins the name and the chips', () => {
        const shared = clock({ strategy: strategy('round_robin_polling', 'calculated', { ...plain(), shared_windows: 'shared_enable_windows' }) });
        expect(fullClockName(shared)).toBe(['Round-Robin Polling', 'calculated', 'best of several versions', swingsChip(), 'shared enable windows'].join(CHIP_SEPARATOR));
    });
});

describe('distinctionsOf', () => {
    type Listed = Parameters<typeof distinctionsOf>[0][number];
    const listed = (settings: Partial<ClockSettings> = {}, count = 2, id: StrategyId = 'takt_batches', tuning_method: TuningMethod = 'calculated'): Listed =>
        ({ ...clock({ strategy: strategy(id, tuning_method, { ...plain(count), ...settings }) }), evenOutputSwings: count });

    it('gives nothing to a clock whose name is unique in the list', () => {
        expect(distinctionsOf([])).toEqual([]);
        expect(distinctionsOf([listed({ shared_windows: 'shared_enable_windows' }), listed({}, 2, 'exhaust')])).toEqual([null, null]);
    });

    it('gives the chips that not every clock of the name has, in their order', () => {
        const rounded = (window_cycle_ticks: number): Partial<ClockSettings> => ({ window_cycle: [{ kind: 'harmonic_window_cycle' }, { kind: 'rounded_clock', window_cycle_ticks, runs_fast: 0.0002 }] });
        expect(distinctionsOf([
            listed({ ...rounded(600), shared_windows: 'shared_enable_windows' }), listed(rounded(300), 2, 'takt_batches', 'observed'),
            listed({ window_cycle: [{ kind: 'harmonic_window_cycle' }] }), listed({ shared_windows: 'shared_enable_windows' }, 2, 'exhaust'),
        ])).toEqual(['calculated · rounded to 600 ticks, 0.02% fast · shared enable windows', 'observed · rounded to 300 ticks, 0.02% fast', 'calculated', null]);
    });

    it('leaves out the output count, which sets clocks apart without a version', () => {
        const hands = { ...listed({ output_count: { kind: 'hands_brought_in', count: 2 } }), counts: 'destroyed' as const };
        expect(distinctionsOf([listed({}, 2), listed({}, 3), hands])).toEqual([null, null, null]);
    });

    it('numbers the clocks of one name, output count and chips in the order given', () => {
        const shared = { shared_windows: 'shared_enable_windows' } as const;
        expect(distinctionsOf([listed(shared), listed(), listed({}, 3), listed(shared), listed(), listed()]))
            .toEqual(['shared enable windows · version 1', 'version 1', null, 'shared enable windows · version 2', 'version 2', 'version 3']);
    });

    it('numbers clocks that differ only in an output count the page does not show', () => {
        const uneven = (count: number): Listed => ({ ...listed({}, count), evenOutputSwings: undefined });
        expect(labels(uneven(7))).toEqual(['calculated', 'one version']);
        expect(distinctionsOf([uneven(7), uneven(4)])).toEqual(['version 1', 'version 2']);
    });

    it('numbers clocks kept without a strategy that have one label', () => {
        const kept: Listed = { ...listed(), strategy: undefined };
        expect(distinctionsOf([kept, kept, { ...kept, label: 'Other label' }])).toEqual(['version 1', 'version 2', null]);
    });
});

describe('pendingClockName', () => {
    it('uses catalog names for known tasks and keeps labels for other tasks', () => {
        expect(pendingClockName({ id: 'derived', label: 'Observed windows' })).toBe('Time-Study Windows');
        expect(pendingClockName({ id: 'full-hand', label: 'Full-hand output swings' })).toBe('Pitch Pickups');
        expect(pendingClockName({ id: 'primitive-grouped', label: 'Small batches' })).toBe('Round-Robin Polling');
        expect(pendingClockName({ id: 'metered-takers', label: 'Round-Robin Polling, metered takers' })).toBe('Round-Robin Polling');
        expect(pendingClockName({ id: 'per-branch', label: 'Coordinated sources' })).toBe('Coordinated Sources');

        expect(pendingClockName({ id: 'swings-6', label: '6 output swings in a row' })).toBe('6 output swings in a row');
        expect(pendingClockName({ id: 'swings-1', label: '1 output swing in a row' })).toBe('1 output swing in a row');
        // the engine's label where the output machines do not all make the same count
        expect(pendingClockName({ id: 'swings-6', label: 'Takt Batches, swing count 6' })).toBe('Swing count 6');

        expect(pendingClockName({ id: 'other', label: 'Other clock' })).toBe('Other clock');
    });
});
