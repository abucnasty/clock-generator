// Re-encoding the hand layout as output lines preserves the selected clock, windows, verdicts and checks.
// Advisories for output lines and checked output rows have their own reporting tests.
import fs from 'fs';
import path from 'path';
import { expect, test } from 'vitest';
import { parseConfig } from '../../src/config/loader';
import type { Config } from '../../src/config/schema';
import { generateClockAlternatives } from '../../src/crafting/generate-blueprint';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { coreMissing } from './core-backend';
import { firstDifference } from './first-difference';

const ROOT = path.resolve(__dirname, '../..');
const CONVERTED = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines');

const SAMPLES = [
    { name: 'iron plate', section: 'iron-plate-80-car-chest.json', config: 'smelting/iron-plate/iron-plate-80-car-chest.json' },
    { name: 'military science', section: 'military-240.json', config: 'science/military/military-240.json' },
];

/** A value with every member named `output_lines` left out, at any depth */
function withoutLines(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutLines);
    if (value instanceof Map) return new Map([...value].map(([key, it]) => [key, withoutLines(it)]));
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'output_lines').map(([key, it]) => [key, withoutLines(it)]));
}

test.skipIf(coreMissing() !== undefined).each(SAMPLES)('$name: the generation gives the same clocks with the lines as with the hand section', async sample => {
    const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples', sample.config), 'utf8');
    const { output_belt: _output_belt, ...without } = JSON.parse(text);
    const lines = JSON.parse(fs.readFileSync(path.join(CONVERTED, sample.section), 'utf8'));
    const by_hand = generateClockAlternatives(await parseConfig(text), { logger: quiet });
    const by_lines = generateClockAlternatives(await parseConfig(JSON.stringify({ ...without, output_lines: lines })) as Config, { logger: quiet });
    expect(by_hand.alternatives.length).toBeGreaterThan(0);
    expect([by_lines.why_not_stable, by_lines.selected_index]).toEqual([by_hand.why_not_stable, by_hand.selected_index]);
    const ids = (it: typeof by_hand) => it.alternatives.map(alternative => alternative.id);
    expect(ids(by_lines)).toEqual(ids(by_hand));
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
