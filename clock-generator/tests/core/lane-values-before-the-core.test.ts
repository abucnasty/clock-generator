// A supply rate or a stack size that no belt lane can have never reaches a run with copies: a configuration file gets its
// refusal from TypeScript, so what the core says of such a lane in a shared-lane run is no text a user reads. The page's
// entries have the same test (clock-generator-ui/src/worker/laneValues.test.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../src/config/loader';
import { registerOutputLinesPreflight } from '../../src/config/output-lines-plan';
import { generateClockAlternatives } from '../../src/crafting/alternatives/alternatives';
import { currentRunBackend } from '../../src/crafting/plan/run-backend';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { loadCore } from '../../src/node';
import { coreAddonFile, coreMissing } from './core-backend';

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
/** Nine copies that take from both lanes of a belt, which chests fill through two inserters a lane */
const FED_LANES = 'resources/config-samples/science/automation/automation-240.json';
const OUTPUT_LINES = 'src/entities/belt/join/fixtures/converted-output-lines/iron-plate-80-car-chest.json';
const PLATES = 'resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json';

const fedLanes = () => read(FED_LANES);
const withOutputLines = () => {
    const { output_belt: _output_belt, ...config } = read(PLATES);
    return { ...config, output_lines: read(OUTPUT_LINES) };
};

const TOO_SMALL = (field: string) => `Configuration check failed at 'belts[0].lanes[0].${field}': Too small: expected number to be >0 (expected value > 0)`;
const NOT_READ = "Configuration check failed at 'belts[0]': Invalid input";
const REFUSED: [string, object, string][] = [
    ['a rate of 0', { supply_rate: 0 }, TOO_SMALL('supply_rate')],
    ['a rate below 0', { supply_rate: -1 }, TOO_SMALL('supply_rate')],
    ['a rate that is text', { supply_rate: '5' }, NOT_READ],
    ['a rate that is null', { supply_rate: null }, NOT_READ],
    ['stacks of 0', { stack_size: 0 }, TOO_SMALL('stack_size')],
    ['stacks below 0', { stack_size: -1 }, TOO_SMALL('stack_size')],
    ['stacks of 2.5', { stack_size: 2.5 }, NOT_READ],
    // the schema takes any whole number, the engine the stacks of the game
    ['stacks of 5', { stack_size: 5 }, 'Invalid stack size: 5'],
];

let folder: string;
let requests: any[];
let restore: () => void;
beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-values-'));
    requests = [];
    if (coreMissing() !== undefined) return;
    const backend = currentRunBackend()!;
    const { core } = backend;
    backend.core = { run(text) { requests.push(JSON.parse(text)); return core.run(text); } };
    const binding = loadCore(coreAddonFile());
    registerOutputLinesPreflight(config => { requests.push({ kind: 'preflight', config }); return binding.outputLinesPreflight(config); });
    restore = () => {
        backend.core = core;
        registerOutputLinesPreflight(config => binding.outputLinesPreflight(config));
    };
});
afterEach(() => { restore?.(); fs.rmSync(folder, { recursive: true }); });

/** The sample with `lane` written over its first lane, through a file, as the command line reads it */
async function generated(config: any, lane: object) {
    Object.assign(config.belts[0].lanes[0], lane);
    const file = path.join(folder, 'config.json');
    fs.writeFileSync(file, JSON.stringify(config));
    return generateClockAlternatives(await loadConfigFromFile(file), { logger: quiet });
}
const runsWithCopies = () => requests.filter(request => request.copies !== undefined).map(request => JSON.parse(request.copies));

it('asks the core for a run with the copies on lanes that inserters fill, where the rate is one', async () => {
    await generated(fedLanes(), { supply_rate: 120 });
    const [first] = runsWithCopies();
    expect(first.rows.map((row: any) => [row.belt_id, row.lane, row.feeders.length])).toEqual([[1, 1, 2], [1, 2, 2]]);
    expect(first.config.belts[0].lanes[0]).toMatchObject({ supply_rate: 120, stack_size: 4 });
});

for (const [build, made] of [['lanes that inserters fill', fedLanes], ['output lines', withOutputLines]] as const) {
    it.each(REFUSED)(`refuses %s on a build with ${build} before any run with copies`, async (_name, lane, text) => {
        await expect(generated(made(), lane)).rejects.toThrow(text);
        expect(runsWithCopies()).toEqual([]);
    });
}
