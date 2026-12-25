// The files of ci/shared-tests.json share their processes, so none may leave anything for the next one. Three things hold that:
// tests/shared-process.setup.ts compares the state of the process before and after each file, Node refuses them files, processes and
// threads (vitest.config.ts), and this file looks in their code for what neither can see. It also plants files that break the rule.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import { startVitest, type TestModule } from 'vitest/node';
import shared_tests from '../../ci/shared-tests.json';
import { source_tests } from '../../ci/source-tests';
import unit_config from '../../vitest.config';

const root = path.resolve(__dirname, '../..');

/** What a shared file may call on `vi`: a spy that is left on something shows in the state of the process */
const allowed_of_vi = new Set(['fn', 'spyOn', 'mocked', 'restoreAllMocks']);
/** A timer can fire in the next file, and is not seen in the state. A snapshot is written by the test's process, which may not write */
const refused_names = /^(setTimeout|setInterval|setImmediate|toMatch\w*Snapshot|toThrowErrorMatching\w*Snapshot)$/;

/** The names in the code that a shared file may not use; the same words in a text or a comment are none */
function refusedIn(code: string): string[] {
    const found = new Set<string>();
    const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && ['vi', 'vitest'].includes(node.expression.text)
            && !allowed_of_vi.has(node.name.text)) found.add(`vi.${node.name.text}`);
        if (ts.isIdentifier(node) && refused_names.test(node.text)) found.add(node.text);
        ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile('a.test.ts', code, ts.ScriptTarget.Latest));
    return [...found];
}

/** A test file and the test helpers it imports, directly or through others; the engine itself is not among them */
function filesOf(test: string): string[] {
    const files = new Set<string>();
    const visit = (file: string): void => {
        if (files.has(file)) return;
        files.add(file);
        for (const { fileName } of ts.preProcessFile(fs.readFileSync(file, 'utf8')).importedFiles) {
            if (!fileName.startsWith('.')) continue;
            const target = path.resolve(path.dirname(file), fileName);
            const found = [target, `${target}.ts`, path.join(target, 'index.ts')].find(it => /\.(ts|cjs|js|mjs)$/.test(it) && fs.existsSync(it));
            if (found && (!found.startsWith(path.join(root, 'src') + path.sep) || found.endsWith('.test.ts'))) visit(found);
        }
    };
    visit(path.join(root, test));
    return [...files];
}

describe('ci/shared-tests.json', () => {
    it('lists each file once, and only files that exist and run the build', () => {
        expect(shared_tests).toEqual([...new Set(shared_tests)]);
        expect(shared_tests.filter(file => !fs.existsSync(path.join(root, file)) || file in source_tests)).toEqual([]);
    });

    it('lists no file that uses what its process could not show', () => {
        const refused = new Map<string, string[]>();
        const refusedOf = (file: string) => {
            const known = refused.get(file) ?? refusedIn(fs.readFileSync(file, 'utf8'));
            refused.set(file, known);
            return known;
        };
        expect(shared_tests.flatMap(test => filesOf(test).flatMap(file => refusedOf(file).map(name => `${test}: ${name} in ${path.relative(root, file)}`)))).toEqual([]);
    });

    it.each([
        ['vi.mock("./x");', 'vi.mock'],
        ['vi\n    .useFakeTimers();', 'vi.useFakeTimers'],
        ['if (on) vi.stubGlobal("fetch", vi.fn());', 'vi.stubGlobal'],
        ['beforeEach(() => vi.stubEnv("A", "1"));', 'vi.stubEnv'],
        ['setTimeout(() => {}, 1);', 'setTimeout'],
        ['import { setInterval as every } from "node:timers";', 'setInterval'],
        ['expect(it).toMatchInlineSnapshot();', 'toMatchInlineSnapshot'],
    ])('refuses %j', (code, name) => expect(refusedIn(code)).toEqual([name]));

    it.each(['const run = vi.fn();', 'vi.spyOn(owner, "run");', '// vi.mock("./x");', '"setTimeout";'])('allows %j', code => expect(refusedIn(code)).toEqual([]));
});

describe('a file that breaks the rule', () => {
    const folder = 'tests/ci/shared-tests';
    const planted = fs.readdirSync(path.join(root, folder)).map(file => file.replace('.planted.ts', '')).sort();
    let results: Map<string, TestModule>;

    // the planted files run one after another in one process, with the settings of the project
    beforeAll(async () => {
        const project = (unit_config.test!.projects as TestProjectInlineConfiguration[]).find(it => it.test?.name === 'unit-shared')!;
        const vitest = await startVitest('test', [], {
            ...project.test, config: false, root, watch: false, cache: false, include: [`${folder}/*.planted.ts`], reporters: [{}], maxWorkers: 1, silent: true,
        }, { plugins: project.plugins });
        results = new Map(vitest.state.getTestModules().map(it => [path.basename(it.moduleId, '.planted.ts'), it]));
        await vitest.close();
        // the failures of the planted files are no failure of this process
        process.exitCode = undefined;
    });

    const errorsOf = (name: string) => {
        const file = results.get(name)!;
        return [...file.errors(), ...[...file.children.allTests()].flatMap(test => test.result().errors ?? [])].map(error => error.message).join('\n');
    };

    it('runs every planted file', () => expect([...results.keys()].sort()).toEqual(planted));

    it.each([
        ['environment', 'leaves changed: the environment variable PLANTED. Put it back'],
        ['import', 'leaves changed: the environment variable PLANTED_ON_IMPORT. Put it back'],
        ['folder', 'leaves changed: the working folder. Put it back'],
        ['global', 'leaves changed: the global Math. Put it back'],
        ['prototype', 'leaves changed: the global Array. Put it back'],
        ['listener', 'leaves changed: the listeners of the process to SIGUSR2. Put it back'],
        ['spy', 'leaves changed: FactorioDataService in dist/data/factorio-data-service.js. Put it back'],
        ['engine-state', 'leaves changed: preflight in dist/config/output-lines-plan.js'],
        ['game-data', 'object is not extensible'],
        ['written-file', '--allow-fs-write'],
        ['process', '--allow-child-process'],
        ['thread', '--allow-worker'],
        ['broken', 'planted failure'],
    ])('fails by itself: %s', (name, message) => expect(errorsOf(name)).toContain(message));

    it('does not fail another file', () => expect(errorsOf('tidy')).toBe(''));
});
