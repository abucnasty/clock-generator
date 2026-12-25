// Re-encoding the hand layout as output lines preserves the selected clock, windows, verdicts and checks.
// Advisories for output lines and checked output rows have their own reporting tests.
import fs from 'fs';
import path from 'path';
import { expect, test } from 'vitest';
import { parseConfig } from '../../src/config/loader';
import type { Config } from '../../src/config/schema';
import { generateClockAlternatives } from '../../src/crafting/alternatives/alternatives';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { outputLineFormOf, outputLineOf } from '../../src/entities/belt/join/output-line';
import { coreMissing } from './core-backend';
import { firstDifference } from './first-difference';

const ROOT = path.resolve(__dirname, '../..');
const CONVERTED = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines');

/** Five copies on shared input belts with two side-loaded output lines at full lane rate (120/s per lane), so at least one clock holds on one copy and is unstable only because its side belt fills at the join onto the output belt. */
const FIVE_COPY_TWO_LINE_GEARS = {
    setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 240, copies: 5, copy_offset: { x: 9, y: 0 } },
    machines: [
        { id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, prototype: 'assembling-machine-3', quality: 'legendary', crafting_speed: 12, productivity: 100, position: { x: 2.5, y: 1.5 } },
        { id: 2, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, prototype: 'assembling-machine-3', quality: 'legendary', crafting_speed: 12, productivity: 100, position: { x: 2.5, y: 5.5 } },
    ],
    belts: [
        { id: 1, type: 'turbo-transport-belt', flow_direction: 4, lanes: [{ ingredient: { name: 'iron-gear-wheel', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
        { id: 2, type: 'turbo-transport-belt', flow_direction: 4, lanes: [{ ingredient: { name: 'iron-gear-wheel', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
        { id: 3, type: 'turbo-transport-belt', flow_direction: 4, lanes: [
            { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'shared' },
            { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'shared' },
        ] },
        { id: 4, type: 'turbo-transport-belt', flow_direction: 4, lanes: [
            { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'shared' },
            { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'shared' },
        ] },
    ],
    inserters: [
        { id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, belt_direction: 4 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: -0.5 } },
        { id: 2, source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 2, belt_direction: 4 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: 7.5 } },
        { id: 3, source: { type: 'belt', id: 3, near_lane: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: 3.5 } },
        { id: 4, source: { type: 'belt', id: 4, near_lane: 2 }, sink: { type: 'machine', id: 2 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: 3.5 } },
    ],
    output_belt: {
        side_belts: [
            { outputs: [1, 3, 5, 7, 9], lane: 'right', tiles: 3, left_curves: 1, right_curves: 1 },
            { outputs: [2, 4, 6, 8, 10], lane: 'left', tiles: 3, left_curves: 1, right_curves: 1 },
        ],
        stretch_groups: [[1], [2]],
        stretches: [
            { points: [{ side_load: [1], lane: 'left', layout: 'side-entrance' }, { tiles: 9, side_load: [3], lane: 'left', layout: 'side-entrance' }, { tiles: 9, side_load: [5], lane: 'left', layout: 'side-entrance' }, { tiles: 9, side_load: [7], lane: 'left', layout: 'side-entrance' }, { tiles: 9, side_load: [9], lane: 'left', layout: 'side-entrance' }, { tiles: 10, lane_end: { kind: 'infinite' } }] },
            { points: [{ side_load: [2], lane: 'right', layout: 'side-entrance' }, { tiles: 9, side_load: [4], lane: 'right', layout: 'side-entrance' }, { tiles: 9, side_load: [6], lane: 'right', layout: 'side-entrance' }, { tiles: 9, side_load: [8], lane: 'right', layout: 'side-entrance' }, { tiles: 9, side_load: [10], lane: 'right', layout: 'side-entrance' }, { tiles: 10, lane_end: { kind: 'infinite' } }] },
        ],
    },
};

interface Case { name: string; expect_output_belt_loss: boolean; load(): Promise<{ hand: Config; lines: Config }> }
const SAMPLES: Case[] = [
    {
        name: 'iron plate',
        expect_output_belt_loss: false,
        async load() {
            const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json'), 'utf8');
            const { output_belt: _output_belt, ...without } = JSON.parse(text);
            const lines = JSON.parse(fs.readFileSync(path.join(CONVERTED, 'iron-plate-80-car-chest.json'), 'utf8'));
            return { hand: await parseConfig(text), lines: await parseConfig(JSON.stringify({ ...without, output_lines: lines })) as Config };
        },
    },
    {
        name: 'five-copy two-line gears',
        expect_output_belt_loss: true,
        async load() {
            const hand = await parseConfig(JSON.stringify(FIVE_COPY_TWO_LINE_GEARS));
            const { end_lines, ...kept } = outputLineFormOf(outputLineOf(hand)!);
            const terminal_lanes = [
                { line: end_lines[0], belt: 1, lane: 1, physical: 1 },
                { line: end_lines[1], belt: 1, lane: 1, physical: 2 },
                { line: end_lines[2], belt: 2, lane: 1, physical: 1 },
                { line: end_lines[3], belt: 2, lane: 1, physical: 2 },
            ];
            const { output_belt: _output_belt, ...without } = FIVE_COPY_TWO_LINE_GEARS;
            const lines = await parseConfig(JSON.stringify({ ...without, output_lines: { ...kept, terminal_lanes, fallbacks: [] } })) as Config;
            return { hand, lines };
        },
    },
];

/** A value with every member named `output_lines` left out, at any depth */
function withoutLines(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutLines);
    if (value instanceof Map) return new Map([...value].map(([key, it]) => [key, withoutLines(it)]));
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'output_lines').map(([key, it]) => [key, withoutLines(it)]));
}

test.skipIf(coreMissing() !== undefined).each(SAMPLES)('$name: the generation gives the same clocks with the lines as with the hand section', async sample => {
    const { hand: hand_config, lines: lines_config } = await sample.load();
    const by_hand = generateClockAlternatives(hand_config, { logger: quiet });
    const by_lines = generateClockAlternatives(lines_config, { logger: quiet });
    expect(by_hand.alternatives.length).toBeGreaterThan(0);
    expect([by_lines.why_not_stable, by_lines.selected_index]).toEqual([by_hand.why_not_stable, by_hand.selected_index]);
    const ids = (it: typeof by_hand) => it.alternatives.map(alternative => alternative.id);
    expect(ids(by_lines)).toEqual(ids(by_hand));
    if (sample.expect_output_belt_loss) {
        const outputBeltUnstable = (it: typeof by_hand) => it.alternatives.filter(alternative =>
            alternative.verdict === 'unstable'
            && alternative.checked_lanes?.copies_made !== undefined
            && alternative.shared_lane_loss_note?.startsWith('It is not stable on its output belt.'));
        expect(outputBeltUnstable(by_hand).length).toBeGreaterThan(0);
        expect(outputBeltUnstable(by_lines).map(alternative => alternative.id)).toEqual(outputBeltUnstable(by_hand).map(alternative => alternative.id));
    }
    by_hand.alternatives.forEach((hand, at) => {
        const { insights, checked_lanes, description, shared_lane_loss_note, ...rest } = withoutLines(by_lines.alternatives[at]) as typeof hand;
        const { insights: hand_insights, checked_lanes: hand_checked, description: hand_description, shared_lane_loss_note: hand_loss_note,
            ...hand_rest } = withoutLines(hand) as typeof hand;
        const outputNote = ({ id }: { id: string }) => id === 'side-loaded-drop' || id === 'lanes-exactly-full'
            || id.startsWith('output-line-') || id.startsWith('output-lines-');
        expect(description.replace(shared_lane_loss_note === undefined ? "" : ` ${shared_lane_loss_note}`, ""))
            .toBe(hand_description.replace(hand_loss_note === undefined ? "" : ` ${hand_loss_note}`, ""));
        const assessment = (clock: typeof hand_rest) => {
            const { shared_lane_losses, ...same } = clock.assessment;
            const input_losses = shared_lane_losses?.filter(loss => !("output_line" in loss) || loss.output_line === undefined);
            return { ...same, ...(input_losses?.length && { shared_lane_losses: input_losses }) };
        };
        expect(firstDifference({ ...hand_rest, assessment: assessment(hand_rest) }, { ...rest, assessment: assessment(rest) }), hand.id).toBeUndefined();
        expect(firstDifference(hand_insights.filter(it => !outputNote(it)), insights.filter(it => !outputNote(it)))).toBeUndefined();
        expect(checked_lanes?.copies_made).toEqual(hand_checked?.copies_made);
        expect(insights.some(it => it.id === 'side-loaded-drop')).toBe(false);
    });
}, 600_000);
