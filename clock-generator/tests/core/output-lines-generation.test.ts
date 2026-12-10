// The whole generation of a sample with its hand section written as `output_lines`: the same clocks, verdicts, assessments
// and insights as with `output_belt`, every value compared but the `output_lines` members a config with output lines gets
// (output-lines-parity.test.ts asserts them). Iron plate runs the lines in its runs of one copy; military science runs
// them in its runs of the copies and their loss trials. Planning reads the lines as it reads the hand section where the
// core's preflight finds their drops eligible (config/output-lines-plan.ts): the region cut is refused, and the drop
// spacing and the line-not-judged insights leave the drops on the lines to the run. One insight more where the lines show
// it: military science's side belts all join one lane of each output belt, which the lines' end lanes carry exactly at the
// target (`lanes-exactly-full`); the hand section's planning weighs the sum of the drops onto the belt.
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
    { name: 'iron plate', section: 'iron-plate-80-car-chest.json', config: 'smelting/iron-plate/iron-plate-80-car-chest.json', full: false },
    { name: 'military science', section: 'military-240.json', config: 'science/military/military-240.json', full: true },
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
        const { insights, ...rest } = withoutLines(by_lines.alternatives[at]) as typeof hand;
        const { insights: hand_insights, ...hand_rest } = withoutLines(hand) as typeof hand;
        expect(firstDifference(hand_rest, rest)).toBeUndefined();
        expect(firstDifference(hand_insights, insights?.filter(insight => insight.id !== 'lanes-exactly-full'))).toBeUndefined();
        expect(insights?.some(insight => insight.id === 'lanes-exactly-full')).toBe(sample.full);
    });
}, 600_000);
