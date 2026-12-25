import { describe, expect, it } from 'vitest';
import { atOnce, type Step } from './at-once';

/** Steps that take turns of the event loop, and what happened: "+a" at a start, "-a" at an end */
function recorded(...steps: [name: string, turns: number, after?: string][]) {
    const log: string[] = [];
    const list: Step[] = steps.map(([name, turns, after]) => ({ name, after, run: async () => {
        log.push(`+${name}`);
        for (let turn = 0; turn < turns; turn++) await new Promise(resolve => setTimeout(resolve));
        log.push(`-${name}`);
    } }));
    return { log, list };
}

describe('atOnce', () => {
    it('runs every step once, in order, and never more than the limit side by side', async () => {
        const { log, list } = recorded(['a', 3], ['b', 1], ['c', 5], ['d', 1], ['e', 1]);
        await atOnce(list, 2);
        expect(log.filter(line => line.startsWith('+'))).toEqual(['+a', '+b', '+c', '+d', '+e']);
        expect(log.filter(line => line.startsWith('-')).sort()).toEqual(['-a', '-b', '-c', '-d', '-e']);
        let running = 0;
        expect(Math.max(...log.map(line => running += line.startsWith('+') ? 1 : -1))).toBe(2);
    });

    it('holds a step back until the one it names has ended, and lets later ones pass it', async () => {
        const { log, list } = recorded(['first', 4], ['held', 1, 'first'], ['free', 1]);
        await atOnce(list, 3);
        expect(log.indexOf('+free')).toBeLessThan(log.indexOf('-first'));
        expect(log.indexOf('+held')).toBeGreaterThan(log.indexOf('-first'));
    });

    it('stops when a step throws, or waits for a step that is not there', async () => {
        await expect(atOnce([{ name: 'a', run: () => Promise.reject(new Error('broken')) }], 2)).rejects.toThrow('broken');
        await expect(atOnce(recorded(['a', 1, 'nothing']).list, 2)).rejects.toThrow('Steps that never start: a');
    });
});
