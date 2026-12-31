import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { exampleFile, exampleSummary, readExampleManifest, type ExampleBuild } from './exampleBuilds';

const logistic: ExampleBuild = { id: 'logistic-science', file: 'logistic-science.json', item: fixtureItem('logistic-science-pack'),
    items_per_second: 240, copies: 11, machines: 1, inserters: 2, belts: 2, chests: 0 };
const logistic_with_layout: ExampleBuild = {
    ...logistic,
    layout: { file: 'logistic-science-layout.json', copies: 1, machines: 11, inserters: 22, belts: 3, chests: 0 },
};
/** A second example, `logistic` under another id with these Copies */
const chemical = (copies: number): ExampleBuild => ({ ...logistic, id: 'chemical-science', copies });
const { chests: _chests, ...missing_chests } = logistic;
void _chests;

describe('readExampleManifest', () => {
    it('keeps every registered example for supported inputs', () => {
        const cases = [
            { why: 'a good list', examples: [logistic] },
            { why: 'a list with layout build info', examples: [logistic_with_layout] },
            { why: 'a list with a rate that is an exact fraction', examples: [logistic, { ...chemical(1), items_per_second: { numerator: 480, denominator: 11 } }] },
            ...[5.5, 2.25, 0.5, 0.001, 0.0625].map(copies => ({ why: `a list with supported Copies ${copies}`, examples: [logistic, chemical(copies)] })),
        ];
        for (const { examples } of cases) {
            expect(readExampleManifest(JSON.stringify(examples))).toEqual(examples);
        }
    });

    it('reads absent and malformed example lists as empty', () => {
        const cases = [
            { why: 'an empty list', text: '[]' },
            { why: 'the HTML page the dev server answers', text: '<!doctype html><html><body></body></html>' },
            { why: 'broken JSON', text: '[{"id": ' },
            { why: 'an object instead of a list', text: JSON.stringify({ examples: [logistic] }) },
            { why: 'a list with a row missing a field', text: JSON.stringify([logistic, missing_chests]) },
            { why: 'a rate of 0', text: JSON.stringify([{ ...logistic, items_per_second: 0 }]) },
            { why: 'a fraction that is not reduced', text: JSON.stringify([{ ...logistic, items_per_second: { numerator: 960, denominator: 22 } }]) },
            ...[0, 0.0001, 1 / 3, -1].map(copies => ({ why: `unsupported Copies ${copies}`, text: JSON.stringify([{ ...logistic, copies }]) })),
            { why: 'Copies 5.5 but 1.5 machines', text: JSON.stringify([{ ...logistic, copies: 5.5, machines: 1.5 }]) },
            { why: 'a layout entry with an empty file', text: JSON.stringify([{ ...logistic_with_layout, layout: { ...logistic_with_layout.layout!, file: '' } }]) },
            { why: 'a layout entry with a negative machine count', text: JSON.stringify([{ ...logistic_with_layout, layout: { ...logistic_with_layout.layout!, machines: -1 } }]) },
            { why: 'a layout entry with invalid copies', text: JSON.stringify([{ ...logistic_with_layout, layout: { ...logistic_with_layout.layout!, copies: 0 } }]) },
        ];
        for (const { text } of cases) {
            expect(readExampleManifest(text)).toEqual([]);
        }
    });
});

describe('exampleFile', () => {
    it('picks the layout file only in layout mode when available', () => {
        expect(exampleFile(logistic_with_layout, 'form')).toBe('logistic-science.json');
        expect(exampleFile(logistic_with_layout, 'layout')).toBe('logistic-science-layout.json');
        expect(exampleFile(logistic, 'layout')).toBe('logistic-science.json');
    });
});

describe('exampleSummary', () => {
    it('summarizes rates, copy counts and inventories', () => {
        const cases = [
            { why: '11 copies, 1 machine and 2 inserters', example: logistic, summary: '240/s · 11 copies · 1 machine, 2 inserters' },
            { why: 'a rate that is an exact fraction', example: { ...logistic, items_per_second: { numerator: 480, denominator: 11 }, copies: 1 },
                summary: '480/11 items/s · 1 copy · 1 machine, 2 inserters' },
            { why: '1 copy, 4 machines and 1 inserter', example: { ...logistic, items_per_second: 22.5, copies: 1, machines: 4, inserters: 1 },
                summary: '22.5/s · 1 copy · 4 machines, 1 inserter' },
        ];
        for (const { example, summary } of cases) {
            expect(exampleSummary(example)).toBe(summary);
        }
        expect(exampleSummary(logistic_with_layout, undefined, 'layout')).toBe('240/s · 1 copy · 11 machines, 22 inserters');
        expect(exampleSummary(logistic_with_layout, undefined, 'form')).toBe('240/s · 11 copies · 1 machine, 2 inserters');
    });
});

it('shows a fractional fluid rate with its fluid unit', () => {
    expect(exampleSummary({ ...logistic, item: fixtureItem('steam'), items_per_second: { numerator: 125, denominator: 3 } }))
        .toBe('125/3 fluid/s · 11 copies · 1 machine, 2 inserters');
});

it('localizes copies without rounding away the number of copies', () => {
    expect(exampleSummary({ ...logistic, copies: 2.0625 }, 'de-DE')).toContain('2,0625 copies');
});
