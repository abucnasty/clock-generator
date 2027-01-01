// The page fetches /data-filtered.json, the game data the generator reads from its resources folder, and the example
// builds "Try an example" offers. Only the generator's copies are committed: this Vite plugin puts them in public/
// whenever Vite starts (dev server, build, the browser check's server), and the dev server copies them again when the
// generator's files change. It was npm's `predev`/`prebuild`, which never run with npm's ignore-scripts on, and a page
// served with an older engine's data fails on any section the engine has gained since.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FactorioData } from 'clock-generator/browser';
import type { Plugin } from 'vite';
import { buildExampleLayout, exampleAnswersPath, exampleBlueprintPath, type ExampleAnswers } from './example-layout.ts';
import { EXAMPLES } from './examples.ts';

const DATA = new URL(import.meta.resolve('clock-generator/resources/data-filtered.json'));
const sample = (path: string) => new URL(import.meta.resolve(`clock-generator/resources/config-samples/${path}`));
const PUBLIC = new URL('../public/', import.meta.url);

/** The generator's files this copies, which the dev server watches */
const SOURCES = [
    DATA,
    ...EXAMPLES.flatMap(({ path }) => [sample(path), sample(exampleBlueprintPath(path)), sample(exampleAnswersPath(path))]),
].map((url) => fileURLToPath(url));

const count = (list: unknown) => (Array.isArray(list) ? list.length : 0);

function readRequiredSample(path: string): string {
    const source = sample(path);
    if (!existsSync(source)) {
        throw new Error(`game data: the example file ${path} is missing from clock-generator/resources/config-samples/`);
    }
    return readFileSync(source, 'utf8');
}

function copyGameData(): void {
    copyFileSync(DATA, new URL('data-filtered.json', PUBLIC));
    const data = JSON.parse(readFileSync(DATA, 'utf8')) as FactorioData;

    const examples = new URL('examples/', PUBLIC);
    rmSync(examples, { recursive: true, force: true });
    mkdirSync(examples, { recursive: true });
    const manifest = EXAMPLES.map(({ id, path }) => {
        const text = readRequiredSample(path);
        const config = JSON.parse(text);
        const file = `${id}.json`;
        writeFileSync(new URL(file, examples), text);

        const blueprint_text = readRequiredSample(exampleBlueprintPath(path));
        const answers = JSON.parse(readRequiredSample(exampleAnswersPath(path))) as ExampleAnswers;
        const layout = buildExampleLayout(id, blueprint_text, answers, data);
        const setpointKey = (setpoint: { item: unknown; items_per_second: unknown; counts?: string }) =>
            JSON.stringify({ item: setpoint.item, items_per_second: setpoint.items_per_second, counts: setpoint.counts ?? 'made' });
        if (setpointKey(config.setpoint) !== setpointKey(layout.build.setpoint)) {
            throw new Error(`game data: example layout ${id} setpoint does not match ${path}`);
        }
        const layout_file = `${id}-layout.json`;
        writeFileSync(new URL(layout_file, examples), JSON.stringify(layout.build));

        return {
            id,
            file,
            item: config.setpoint.item,
            items_per_second: config.setpoint.items_per_second,
            ...(config.setpoint.counts === 'destroyed' && { counts: 'destroyed' }),
            copies: config.setpoint.copies ?? 1,
            machines: count(config.machines),
            inserters: count(config.inserters),
            belts: count(config.belts),
            chests: count(config.chests),
            layout: {
                file: layout_file,
                ...layout.counts,
            },
        };
    });
    writeFileSync(new URL('index.json', examples), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function gameDataPlugin(): Plugin {
    return {
        name: 'game-data',
        // the tests read the generator's data where it is and leave public/ alone
        apply: () => !process.env.VITEST,
        // before the dev server lists public/, which it serves only the files of until its watcher is ready
        configResolved() {
            copyGameData();
        },
        configureServer(server) {
            server.watcher.add(SOURCES);
            server.watcher.on('change', (file) => {
                if (!SOURCES.includes(file)) return;
                copyGameData();
                // the workers loaded the data once, when the page started
                server.ws.send({ type: 'full-reload' });
            });
        },
    };
}
