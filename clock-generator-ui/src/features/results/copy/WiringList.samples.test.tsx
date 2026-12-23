import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateClockAlternatives, generateClockForConfig, type BlueprintGenerationResult, type Config } from 'clock-generator';
import { config_paths, loadConfigFromFile } from 'clock-generator/testing';
import { GameNamesContext } from '@/hooks/useGameNames';
import { installFactsOf, type ClockInstallFacts } from '@/worker/installFacts';
import { firstLineOf, wiringRowKey } from '@/utils/installSteps';
import { WiringList } from './InstallSteps';

// Generates the clock of every sample, which takes minutes (the original pink science sample alone about a minute): CI runs
// this file in a job of its own (`npm run test:samples`) and leaves it out of the others (`npm run test:fast`).
const movesOf = () => ({ items: [], route: '' });
const render = (install: ClockInstallFacts) => renderToStaticMarkup(
    <GameNamesContext.Provider value={{ item: { car: 'Car', 'iron-ore': 'Iron ore', 'big-mining-drill': 'Big mining drill', 'iron-plate': 'Iron plate' }, recipe: { 'iron-plate': 'Iron plate' } }}>
        <WiringList install={install} movesOf={movesOf} />
    </GameNamesContext.Provider>,
);

// every sample's clock, made as the page makes it: each combinator that switches an inserter or a drill on is a row of
// the wiring list with the first line of its description
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
/** The clock the page selects. A build whose first plan runs to a window cycle too long to simulate is planned as the page plans it, in alternatives. */
function clockOf(config: Config): BlueprintGenerationResult {
    try {
        return generateClockForConfig(config, { logger: quiet });
    } catch (error) {
        if (!(error instanceof Error) || !/exceeds maximum allowed/.test(error.message)) throw error;
        const generated = generateClockAlternatives(config, { logger: quiet });
        return generated.alternatives[generated.selected_index].result;
    }
}
type Blueprint = BlueprintGenerationResult['blueprint'];
/** The first line of each combinator that switches inserters or drills on, by the entities its tags name: "inserter:5,14", "drill:2" */
function firstLinesOf(blueprint: Blueprint): Map<string, string> {
    const lines = new Map<string, string>();
    for (const entity of blueprint.entities) {
        const tags = entity.tags?.clock_generator;
        for (const [kind, ids] of [['inserter', tags?.inserters], ['drill', tags?.drills]] as const) {
            if (ids !== undefined && ids.length > 0) lines.set(wiringRowKey(kind, ids), firstLineOf(entity.player_description ?? ''));
        }
    }
    return lines;
}
/** "(E)" or "(AA)" at the end of a first line */
const letterOfLine = (line: string | undefined): string | undefined => /\(([A-Z]+)\)$/.exec(line ?? '')?.[1];

const samples = Object.entries(config_paths);

describe('the wiring list of every sample', () => {
    const no_line: string[] = [];
    const books: string[] = [];

    // the two tests of a sample read one generation of it, which is let go before the next sample
    describe.each(samples)('%s', (key, file) => {
        let made: BlueprintGenerationResult | undefined;
        beforeAll(async () => { made = clockOf(await loadConfigFromFile(file)); }, 300_000);
        afterAll(() => { made = undefined; });

        it(`${key}: every combinator has its line`, () => {
            const result = made!;
            const install = installFactsOf(result);
            const combinators = result.blueprint.entities.flatMap(entity => {
                const tags = entity.tags?.clock_generator;
                return [
                    ...(tags?.inserters?.length ? [{ key: wiringRowKey('inserter', tags.inserters), description: entity.player_description }] : []),
                    ...(tags?.drills?.length ? [{ key: wiringRowKey('drill', tags.drills), description: entity.player_description }] : []),
                ];
            });
            for (const { key, description } of combinators) {
                expect(description, key).toBeTruthy();
                expect(install.lines[key], key).toBe(firstLineOf(description!));
                // under the header, a line of source, item and sink for each inserter or drill the combinator switches on
                // A compact description points to the full list, and older descriptions can end at the game's byte limit.
                const named = description!.split('\n').flatMap(line => {
                    const match = /^(?:(?:Inserters?|Drills?) )?(\d+(?:, \d+)*): \S.* → \S.* → \S.*$/.exec(line);
                    return match ? match[1].split(', ').map(Number) : [];
                });
                const ids = key.split(':')[1].split(',').map(Number);
                if (/(?:See the wiring reference for the full (?:inserter|drill) list\.|\.\.\.)$/.test(description!)) {
                    expect(ids, key).toEqual(expect.arrayContaining(named));
                } else {
                    expect(named.sort((x, y) => x - y), key).toEqual(ids.sort((x, y) => x - y));
                }
            }
            expect(Object.keys(install.lines).sort()).toEqual(combinators.map(it => it.key).sort());
            // the schedule and the tags name the same rows
            expect(install.wiring.length + install.drills.length).toBe(combinators.length);
            const html = render(install);
            expect(html.match(/data-wiring-line/g) ?? []).toHaveLength(combinators.length);
            expect(html).not.toMatch(/\[(entity|item|recipe|fluid|quality)=/);
        });

        // The letter a user matches in the game is the letter the page shows: the page's rows get it from the generator's rule, run on
        // rows the page derives apart from the generator's own groups (`installFactsOf`); this holds the two equal on every sample
        it(`${key}: the page's letter of each row is the letter its combinator's first line ends in`, () => {
            const result = made!;
            const install = installFactsOf(result);
            const lines = firstLinesOf(result.blueprint);
            const rows = [...install.wiring.map(ids => wiringRowKey('inserter', ids)), ...install.drills.map(ids => wiringRowKey('drill', ids))];

            // every scheduled inserter is in exactly one row, and no combinator is in both an inserter row and a drill row
            const scheduled = result.schedule.inserter_combinators.flatMap(combinator => combinator.inserter_ids);
            const inserter_ids = install.wiring.flat();
            expect(new Set(inserter_ids).size, `${key}: an inserter in two rows`).toBe(inserter_ids.length);
            expect([...inserter_ids].sort((a, b) => a - b), key).toEqual([...scheduled].sort((a, b) => a - b));
            const entity_keys = result.blueprint.entities.flatMap(entity => {
                const tags = entity.tags?.clock_generator;
                return [...(tags?.inserters?.length ? ['inserter'] : []), ...(tags?.drills?.length ? ['drill'] : [])].map(kind => `${entity.entity_number}:${kind}`);
            });
            expect(new Set(entity_keys.map(it => it.split(':')[0])).size, `${key}: a combinator that switches inserters and drills on`).toBe(entity_keys.length);

            for (const row of rows) {
                if (!lines.has(row) || lines.get(row) === '') {
                    // an untagged decider: the page gives its row no letter
                    no_line.push(`${key} ${row}`);
                    expect(install.letters?.[row], `${key} ${row}`).toBeUndefined();
                    continue;
                }
                expect(install.letters?.[row]?.letter, `${key} ${row}: ${lines.get(row)}`).toBe(letterOfLine(lines.get(row)));
                expect(letterOfLine(lines.get(row)), `${key} ${row}: ${lines.get(row)}`).toBeDefined();
            }

            // the book's modulo blueprint says the same letter of the same row
            if (result.modulo_blueprint !== undefined) {
                books.push(key);
                const modulo_lines = firstLinesOf(result.modulo_blueprint);
                for (const row of rows) {
                    if (lines.has(row)) expect(letterOfLine(modulo_lines.get(row)), `${key} ${row} in the modulo blueprint`).toBe(install.letters?.[row]?.letter);
                }
            }
        });
    });

    it('lists the rows without a first line, and the samples whose selected clock is a book', () => {
        // a fresh clock leaves no row without a line; naming them is what a change of the generator would show
        expect(no_line).toEqual([]);
        expect(books.length).toBeGreaterThan(0);
    });
});
