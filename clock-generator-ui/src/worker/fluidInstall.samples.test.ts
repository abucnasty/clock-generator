import { expect, it } from 'vitest';
import { FactorioDataService, generateClockAlternatives, installRunBackend, parseConfigFromJson } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { decompressed } from '../../../clock-generator/tests/committed-data.cjs';
import { core_module } from '../test/coreWasm';
import { layoutCombinatorsOf } from '../utils/layoutCombinators';
import { openCoreJob } from './coreSession';
import { installFactsOf } from './installFacts';

const logger = { log() {}, warn() {}, error() {}, debug() {} };

it.each(['iron', 'copper'] as const)('reads the scheduled arms in both %s recording pastes', metal => {
    const fixture = new URL(`../../../clock-generator/tests/game/builds/fluid-clock-configs/${metal}.json.zst`, import.meta.url);
    const config = parseConfigFromJson(decompressed(fixture));
    FactorioDataService.initialize(JSON.parse(factorioData));
    const core = openCoreJob(core_module, factorioData);
    installRunBackend({ core, periodic_stock: true });
    try {
        const generated = generateClockAlternatives(config, { logger });
        const { result: clock } = generated.alternatives[generated.selected_index];
        const { modulo_blueprint, modulo_schedule } = clock;
        if (modulo_blueprint === undefined || modulo_schedule === undefined) {
            throw new Error(`Missing modulo paste for the ${metal} recording`);
        }

        for (const result of [clock, { ...clock, blueprint: modulo_blueprint, schedule: modulo_schedule }]) {
            const facts = installFactsOf(result);
            expect(facts, result.blueprint.label).toMatchObject({ book: true, wiring: [[1], [2]], drills: [] });
            expect(Object.keys(facts.lines)).toEqual(['inserter:1', 'inserter:2']);
            expect(layoutCombinatorsOf(facts)).toEqual([
                { key: 'inserter:1', kind: 'inserter', ids: [1], letter: expect.objectContaining({ letter: 'A' }), items: [{ name: `${metal}-ore`, quality: 'normal' }] },
                { key: 'inserter:2', kind: 'inserter', ids: [2], letter: expect.objectContaining({ letter: 'B' }), items: [{ name: 'calcite', quality: 'normal' }] },
            ]);
        }
    } finally {
        installRunBackend(undefined);
        core.close();
    }
}, 60_000);
