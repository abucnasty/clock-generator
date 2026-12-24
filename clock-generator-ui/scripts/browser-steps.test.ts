import { describe, expect, it } from 'vitest';
import { BROWSER_STEPS, readPart, stepsOfPart } from './browser-steps';

const partsOf = (parts: number) => Array.from({ length: parts }, (_, i) => stepsOfPart(BROWSER_STEPS, { part: i + 1, parts }));
const names = (steps: readonly { name: string }[]) => steps.map(step => step.name).sort();

describe('the parts of the browser check', () => {
    it.each([1, 2, 3])('hold every step exactly once, with %i in all', (parts) => {
        expect(new Set(names(BROWSER_STEPS)).size).toBe(BROWSER_STEPS.length);
        expect(names(partsOf(parts).flat())).toEqual(names(BROWSER_STEPS));
    });

    it.each([1, 2, 3])('keep a step with the one it waits for, with %i in all', (parts) => {
        for (const steps of partsOf(parts)) {
            const here = names(steps);
            expect(steps.filter(step => step.after !== undefined && !here.includes(step.after))).toEqual([]);
        }
    });

    it('are split by the seconds of the steps', () => {
        const steps = [['a', 5], ['b', 9], ['c', 3], ['d', 2, 'c'], ['e', 1, 'd']].map(([name, seconds, after]) =>
            ({ name, seconds, after }) as { name: string; seconds: number; after?: string });
        expect([1, 2].map(part => stepsOfPart(steps, { part, parts: 2 }).map(step => step.name))).toEqual([['b'], ['a', 'c', 'd', 'e']]);
    });

    it('stop at a part without a step', () => {
        expect(() => stepsOfPart(BROWSER_STEPS, { part: 24, parts: 24 })).toThrow('Part 24/24 has no step');
    });
});

describe('readPart', () => {
    it('reads the part, and takes the whole check without the option', () => {
        expect(readPart(['--part', '2/3'])).toEqual({ part: 2, parts: 3 });
        expect(readPart(['--part=1/2'])).toEqual({ part: 1, parts: 2 });
        expect(readPart([])).toEqual({ part: 1, parts: 1 });
    });

    it.each([['0/2'], ['3/2'], ['1/0'], ['1'], ['a/b'], ['1/2/3'], ['-1/2'], ['1.5/2'], ['']])('refuses the part "%s"', (part) => {
        expect(() => readPart([`--part=${part}`])).toThrow('--part');
    });

    it.each([[['--part']], [['--parts', '1/2']], [['1/2']], [['--part', '1/2', '--part', '2/2']]])('refuses the arguments %j', (args) => {
        expect(() => readPart(args)).toThrow();
    });
});
