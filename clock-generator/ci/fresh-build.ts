import fs from 'node:fs';
import path from 'node:path';
import type { TestProject } from 'vitest/node';

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src');
const dist = path.join(root, 'dist');

/** Where tsc puts the build of a source file of the engine */
export const builtFileOf = (source: string, from = src, to = dist) => path.join(to, path.relative(from, source)).replace(/\.ts$/, '.js');

/** The source files of the engine whose build is missing or older than they are, and tsconfig.build.json when a build is older than it */
export function staleBuilds(from = src, to = dist, config = path.join(root, 'tsconfig.build.json')): string[] {
    const configured = fs.statSync(config).mtimeMs;
    let config_is_newer = false;
    const stale = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return stale(file);
        if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.endsWith('.d.ts')) return [];
        const built = fs.statSync(builtFileOf(file, from, to), { throwIfNoEntry: false })?.mtimeMs;
        if (built !== undefined && built < configured) config_is_newer = true;
        return built === undefined || built < fs.statSync(file).mtimeMs ? [path.relative(path.dirname(from), file)] : [];
    });
    const files = stale(from);
    return config_is_newer ? [...files, path.basename(config)] : files;
}

function requireFreshBuild(): void {
    const stale = staleBuilds();
    if (stale.length === 0) return;
    throw new Error(`These tests run the build in dist/, which is missing or older than ${stale.length} files `
        + `(${stale.slice(0, 3).join(', ')}${stale.length > 3 ? ', ...' : ''}): run \`npm run build\` first`);
}

/** Vitest's global setup of each project that runs the build: before the first test file, and before each rerun of the watch mode */
export default function setup(project: TestProject): void {
    requireFreshBuild();
    project.onTestsRerun(requireFreshBuild);
}
