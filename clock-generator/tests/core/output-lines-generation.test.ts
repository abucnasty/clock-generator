// The whole generation of a sample with its hand section written as `output_lines`: the same clocks, verdicts and
// assessments as with `output_belt`, every value compared but the `output_lines` members a config with output lines gets
// (output-lines-parity.test.ts asserts them). Iron plate runs the lines in its runs of one copy; military science runs
// them in its runs of the copies and their loss trials.
//
// Three places still read the hand section alone, and give a config with output lines more: the cut of a region
// (graph/region-config.ts `cutRegionConfig` refuses only `output_belt`: one more alternative, `coordinated_sources_region`),
// and two insights (insights.ts `outputLineNotJudgedInsights` and the drop spacing insight: `output-line-not-judged-<n>`
// and `drop-spacing`). Those are planning's and the advisories' to settle; this test pins them as they stand.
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
    { name: 'iron plate', section: 'iron-plate-80-car-chest.json', config: 'smelting/iron-plate/iron-plate-80-car-chest.json', copies: 1 },
    { name: 'military science', section: 'military-240.json', config: 'science/military/military-240.json', copies: 5 },
];

/** A value with every member named `output_lines` left out, at any depth */
function withoutLines(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutLines);
    if (value instanceof Map) return new Map([...value].map(([key, it]) => [key, withoutLines(it)]));
    if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'output_lines').map(([key, it]) => [key, withoutLines(it)]));
}

/** The insights a config with output lines gets beside the hand section's, while their gates read `output_belt` alone */
const ADDED_INSIGHT = /^(output-line-not-judged-\d+|drop-spacing)$/;

test.skipIf(coreMissing() !== undefined).each(SAMPLES)('$name: the generation gives the same clocks with the lines as with the hand section', async sample => {
    const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples', sample.config), 'utf8');
    const { output_belt: _output_belt, ...without } = JSON.parse(text);
    const lines = JSON.parse(fs.readFileSync(path.join(CONVERTED, sample.section), 'utf8'));
    const by_hand = generateClockAlternatives(await parseConfig(text), { logger: quiet });
    const by_lines = generateClockAlternatives(await parseConfig(JSON.stringify({ ...without, output_lines: lines })) as Config, { logger: quiet });
    expect(by_hand.alternatives.length).toBeGreaterThan(0);
    expect([by_lines.why_not_stable, by_lines.selected_index]).toEqual([by_hand.why_not_stable, by_hand.selected_index]);
    const ids = (it: typeof by_hand) => it.alternatives.map(alternative => alternative.id);
    // the region's alternative, after every other: the cut of a region refuses the hand section only
    expect(ids(by_lines)).toEqual([...ids(by_hand), ...(sample.copies > 1 ? ['coordinated_sources_region'] : [])]);
    by_hand.alternatives.forEach((hand, at) => {
        const { insights, ...rest } = withoutLines(by_lines.alternatives[at]) as typeof hand;
        const { insights: hand_insights, ...hand_rest } = withoutLines(hand) as typeof hand;
        expect(firstDifference(hand_rest, rest)).toBeUndefined();
        expect(firstDifference(hand_insights, insights?.filter(insight => !ADDED_INSIGHT.test(insight.id)))).toBeUndefined();
    });
}, 600_000);
