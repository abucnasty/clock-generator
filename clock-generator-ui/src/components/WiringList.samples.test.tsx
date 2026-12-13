import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateClockAlternatives, generateClockForConfig, type BlueprintGenerationResult, type Config } from 'clock-generator';
import { ConfigPaths } from '../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../clock-generator/dist/config/loader.js';
import { GameNamesContext } from '../hooks/useGameNames';
import { installFactsOf, type ClockInstallFacts } from '../worker/installFacts';
import { firstLineOf, wiringRowKey } from '../utils/installSteps';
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
const samples = Object.entries(ConfigPaths);

describe('the wiring list of every sample', () => {
    it.each(samples)('%s: every combinator has its line', async (_key, file) => {
        const result = clockOf(await loadConfigFromFile(file));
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
            // (a description Factorio cut has lost its last lines)
            if (!description!.endsWith('...')) {
                const named = description!.split('\n').flatMap(line => {
                    const match = /^(?:Inserters?|Drills?) (\d+(?:, \d+)*): \S.* → \S.* → \S.*$/.exec(line);
                    return match ? match[1].split(', ').map(Number) : [];
                });
                const ids = key.split(':')[1].split(',').map(Number);
                expect(named.sort((x, y) => x - y), key).toEqual(ids.sort((x, y) => x - y));
            }
        }
        expect(Object.keys(install.lines).sort()).toEqual(combinators.map(it => it.key).sort());
        // the schedule and the tags name the same rows
        expect(install.wiring.length + install.drills.length).toBe(combinators.length);
        const html = render(install);
        expect(html.match(/data-wiring-line/g) ?? []).toHaveLength(combinators.length);
        expect(html).not.toMatch(/\[(entity|item|recipe|fluid|quality)=/);
    }, 120_000);
});

// The processing unit build's two groups share deciders between corresponding arms.
describe('the controls a player wires for copied regions', () => {
    it('processing unit 80: one wiring row per decider and both partners on their shared row', async () => {
        const generated = generateClockAlternatives(await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT), { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        const install = installFactsOf(selected.result);
        expect(selected.maker).toBe('region-layer');
        expect(selected.deciders).toBe(7);
        expect(install.wiring).toHaveLength(7);
        expect(install.drills).toEqual([]);
        const PARTNERS: [number, number][] = [[1, 10], [2, 9], [3, 7], [4, 8], [11, 22], [12, 21], [16, 23], [17, 24]];
        for (const [a, b] of PARTNERS) {
            expect(install.wiring.filter(ids => ids.includes(a) && ids.includes(b)), `inserters ${a} and ${b}`).toHaveLength(1);
        }
        // each row's description names every arm it switches
        for (const combinator of selected.result.schedule.inserter_combinators) {
            const description = selected.result.blueprint.entities.find(entity => entity.entity_number === combinator.entity_number)?.player_description ?? '';
            const named = description.split('\n').flatMap(line => {
                const match = /^Inserters? (\d+(?:, \d+)*): /.exec(line);
                return match ? match[1].split(', ').map(Number) : [];
            });
            expect(named.sort((x, y) => x - y), description).toEqual([...combinator.inserter_ids].sort((x, y) => x - y));
        }
        const html = render(install);
        expect(html.match(/data-wiring-line/g) ?? []).toHaveLength(7);
    }, 300_000);
});
