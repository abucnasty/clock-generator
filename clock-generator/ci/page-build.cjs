// The engine for the page's production build: ES modules in dist-page/, from which Vite drops what the page never calls. Tests,
// scripts and the page's dev server run the CommonJS build in dist/.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const engine = path.resolve(__dirname, '..');
const folder = path.join(engine, 'dist-page');

/** Brings dist-page/ up to date with src/, so that a page never ships an older engine than its sources */
function buildForPage() {
    const tsc = path.join(path.dirname(require.resolve('@typescript/native/package.json')), 'bin', 'tsc');
    execFileSync(process.execPath, [tsc, '-b', path.join(engine, 'tsconfig.page.json')], { stdio: 'inherit' });
    // every entry built into dist/, so that no page holds a second copy of the engine from there
    const entries = Object.entries(require('../package.json').exports)
        .filter(([, target]) => target.import?.startsWith('./dist/'))
        .map(([name, target]) => ({ name: `clock-generator${name.slice(1)}`, file: path.join(folder, path.relative('dist', target.import)) }));
    return { folder, entries };
}

module.exports = { buildForPage };
