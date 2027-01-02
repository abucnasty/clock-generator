import { describe, expect, it } from 'vitest';
import { clockOutputCycles, outputCycleAt, outputCycleIndex, outputCycles, outputCycleView } from './outputCycles';

describe('outputCycles', () => {
    it('uses the definition of the transfer plan: five 96-tick output cycles in a 480-tick clock', () => {
        const cycles = outputCycles(96, 480)!;
        expect(cycles.count).toBe(5);
        expect(outputCycleAt(cycles, 0)).toEqual({ start: 0, end: 96, partial: false });
        expect(outputCycleAt(cycles, 1)).toEqual({ start: 96, end: 192, partial: false });
        expect(outputCycleAt(cycles, 4)).toEqual({ start: 384, end: 480, partial: false });
        expect(outputCycleAt(cycles, 5)).toBeNull();
        expect(outputCycleIndex(cycles, 95)).toBe(0);
        expect(outputCycleIndex(cycles, 96)).toBe(1);
        expect(outputCycleIndex(cycles, 480)).toBe(4);
    });

    it('retains fractional planned boundaries without rounding or allocating an array per cycle', () => {
        const cycles = outputCycles(0.1, 0.3)!;
        expect(cycles.count).toBe(3);
        expect(outputCycleAt(cycles, 2)?.start).toBeCloseTo(0.2);
        expect(outputCycleAt(cycles, 2)?.end).toBeCloseTo(0.3);
        expect(outputCycleAt(cycles, 2)?.partial).toBe(false);
        expect(outputCycles(0.001, 24000)?.count).toBe(24_000_000);
    });

    it('handles bounded excerpts and invalid metadata without inventing cycle lengths', () => {
        const cycles = outputCycles(96, 200)!;
        expect(outputCycleAt(cycles, 2)).toEqual({ start: 192, end: 200, partial: true });
        expect(outputCycleAt(cycles, -1)).toBeNull();
        expect(outputCycles(0, 480)).toBeNull();
        expect(outputCycles(NaN, 480)).toBeNull();
        expect(outputCycles(96, Infinity)).toBeNull();
    });
});

describe('outputCycleView', () => {
    it('formats several whole output cycles with inclusive chart ticks and leaves no tick out', () => {
        const clock = { cycleTicks: 64, simulationDurationTicks: 384 };
        const first = outputCycleView(clock, 0);
        expect(first.readout).toBe('Cycle 1 of 6 · ticks 0–63');
        expect(first.domain).toEqual({ start: 0, end: 64 });
        expect(first.explanation).toContain('Move the tick to see another output cycle.');
        expect(first.compare_note).toBeNull();

        const second = outputCycleView(clock, 64);
        expect(second.readout).toBe('Cycle 2 of 6 · ticks 64–127');
        expect(second.domain).toEqual({ start: 64, end: 128 });

        const last = outputCycleView(clock, 383);
        expect(last.readout).toBe('Cycle 6 of 6 · ticks 320–383');
        expect(last.domain).toEqual({ start: 320, end: 384 });
    });

    it('explains when a clock has only one output cycle in its period', () => {
        const single = outputCycleView({ cycleTicks: 120, simulationDurationTicks: 120 }, 45);
        expect(single.count).toBe(1);
        expect(single.readout).toBe('Cycle 1 of 1 · ticks 0–119');
        expect(single.domain).toEqual({ start: 0, end: 120 });
        expect(single.explanation).toBe('This clock’s whole period is one output cycle, so this view matches Enable windows.');
    });

    it('scales output cycles to a rounded period and leaves no tick out on fractional cycle lengths', () => {
        const rounded_even = { cycleTicks: 38.3845, simulationDurationTicks: 76.769, roundedWindowCycleTicks: 76 };
        expect(clockOutputCycles(rounded_even)).toEqual({ period: 76, cycle_ticks: 38, count: 2 });
        expect(outputCycleView(rounded_even, 0)).toMatchObject({ readout: 'Cycle 1 of 2 · ticks 0–37', domain: { start: 0, end: 38 } });
        expect(outputCycleView(rounded_even, 38)).toMatchObject({ readout: 'Cycle 2 of 2 · ticks 38–75', domain: { start: 38, end: 76 } });

        // Fractional cycle length: 3 cycles of 33.5 ticks over a 100.5-tick subtick period (ticks 0..100)
        const fractional = { cycleTicks: 33.5, simulationDurationTicks: 100.5 };
        const spans = [0, 34, 67].map(t => outputCycleView(fractional, t));
        expect(spans.map(s => s.readout)).toEqual([
            'Cycle 1 of 3 · ticks 0–33',
            'Cycle 2 of 3 · ticks 34–66',
            'Cycle 3 of 3 · ticks 67–100',
        ]);
        // Every integer tick 0..100 stands in the range of one cycle only, matching the cycle named for it
        for (let t = 0; t <= 100; t++) {
            const view = outputCycleView(fractional, t);
            const containing = spans.filter(span => t >= span.domain.start && t < span.domain.end);
            expect(containing).toHaveLength(1);
            expect(containing[0].index).toBe(view.index);
            expect(view.domain).toEqual(containing[0].domain);
        }
        // Adjacent cycles partition the integer ticks without overlap or gaps
        for (let i = 0; i < spans.length - 1; i++) {
            expect(spans[i + 1].domain.start).toBe(spans[i].domain.end);
        }

        // Another fractional cycle length: 3 cycles of 10.3 ticks over 30.9 ticks (ticks 0..30)
        const tenths = { cycleTicks: 10.3, simulationDurationTicks: 30.9 };
        const tenth_spans = [0, 11, 21].map(t => outputCycleView(tenths, t));
        expect(tenth_spans.map(s => s.readout)).toEqual([
            'Cycle 1 of 3 · ticks 0–10',
            'Cycle 2 of 3 · ticks 11–20',
            'Cycle 3 of 3 · ticks 21–30',
        ]);
        for (let t = 0; t <= 30; t++) {
            const view = outputCycleView(tenths, t);
            const containing = tenth_spans.filter(span => t >= span.domain.start && t < span.domain.end);
            expect(containing).toHaveLength(1);
            expect(containing[0].index).toBe(view.index);
        }
    });

    it('adds a comparison line only when the two clocks have different output cycles', () => {
        const a = { cycleTicks: 60, simulationDurationTicks: 120 };
        const same = outputCycleView(a, 10, { clock: { cycleTicks: 60, simulationDurationTicks: 120 }, tag_a: '#1', tag_b: '#2' });
        expect(same.compare_note).toBeNull();

        const diff_count = outputCycleView(a, 10, { clock: { cycleTicks: 40, simulationDurationTicks: 120 }, tag_a: '#1', tag_b: '#2' });
        expect(diff_count.readout).toBe('Cycle 1 of 2 · ticks 0–59');
        expect(diff_count.compare_note).toBe('#1 sets the output cycle and ticks for both (#2 has 3 output cycles of 40 ticks).');

        const diff_period = outputCycleView(a, 65, { clock: { cycleTicks: 60, simulationDurationTicks: 240 }, tag_a: '#1', tag_b: '#3' });
        expect(diff_period.readout).toBe('Cycle 2 of 2 · ticks 60–119');
        expect(diff_period.compare_note).toBe('#1 sets the output cycle and ticks for both (#3 has 4 output cycles of 60 ticks).');

        const single_a = outputCycleView({ cycleTicks: 120, simulationDurationTicks: 120 }, 0, { clock: a, tag_a: '#1', tag_b: '#2' });
        expect(single_a.explanation).toBe('This clock’s whole period is one output cycle.');
        expect(single_a.compare_note).toBe('#1 sets the output cycle and ticks for both (#2 has 2 output cycles of 60 ticks).');
    });

    it('names input swings in the explanation when the setpoint counts items destroyed', () => {
        const destroyed = outputCycleView({ cycleTicks: 1920, simulationDurationTicks: 5760, counts: 'destroyed' }, 0);
        expect(destroyed.readout).toBe('Cycle 1 of 3 · ticks 0–1919');
        expect(destroyed.explanation).toBe('The enable windows from one group of input swings to the next. Move the tick to see another output cycle.');
    });

    it('says nothing of output swings in the explanation for a fluid setpoint', () => {
        const fluid = outputCycleView({ cycleTicks: 60, simulationDurationTicks: 180, assessment: { product_kind: 'fluid' } }, 0);
        expect(fluid.readout).toBe('Cycle 1 of 3 · ticks 0–59');
        expect(fluid.explanation).toBe('The enable windows for one output cycle of the period. Move the tick to see another output cycle.');
        expect(fluid.explanation).not.toMatch(/swing/i);
    });
});
