/*
 * How the test files are dealt out to the parts of CI, for the tests of this package (duration-sequencer.ts) and for those of the
 * page (clock-generator-ui/scripts/duration-sequencer.ts). The two packages have a Vitest each, so this file imports none, and it is
 * plain CommonJS. The page loads it as `clock-generator/test-shards`. Its types are in shards.d.cts.
 */
'use strict';

const path = require('node:path');

/** Test files a CI shard is taken to run at once when the files are dealt out: the estimate below was fitted to 3. Only the generation tests run 4 (test.yml) */
const WORKERS = 3;

/**
 * How long a shard takes, in the units of its files' seconds: its files run WORKERS at a time, and the one that starts
 * last or is the longest runs on after the rest. Fitted to the 24 shards of three CI runs (the step took 0.76 of
 * sum/3 + 0.75 of the longest file, plus 3 s, to within 40 s; time per file is a contended figure, which is why 0.76).
 */
function estimatedSeconds(shard, workers = WORKERS) {
    return shard.reduce((sum, item) => sum + item.seconds, 0) / workers + 0.75 * Math.max(0, ...shard.map(item => item.seconds));
}

/**
 * Splits items into `count` shards, longest first onto the shard that is then estimated to finish first (ties go to the
 * shard with the least total). The result depends on the items only (not on their order), so every shard job computes the
 * same split.
 */
function assignShards(items, count, workers = WORKERS) {
    const shards = Array.from({ length: count }, () => []);
    const ordered = [...items].sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const item of ordered) {
        let best = 0;
        let best_cost = Infinity;
        let best_total = Infinity;
        shards.forEach((shard, index) => {
            const cost = estimatedSeconds([...shard, item], workers);
            const total = shard.reduce((sum, it) => sum + it.seconds, 0);
            if (cost < best_cost - 1e-9 || (Math.abs(cost - best_cost) <= 1e-9 && total < best_total)) {
                best = index;
                best_cost = cost;
                best_total = total;
            }
        });
        shards[best].push(item);
    }
    return shards;
}

/** The measured seconds of the known keys; a key that is not known (a new or renamed file) counts as the median */
function secondsOf(keys, known) {
    const measured = Object.values(known).sort((a, b) => a - b);
    const median = measured.length > 0 ? measured[Math.floor(measured.length / 2)] : 1;
    return new Map(keys.map(key => [key, known[key] ?? median]));
}

/**
 * The files of one shard, dealt out by the seconds of `durations`, which is keyed by path from `root`. Every shard job sees the
 * same list of files and the same committed durations, so the shards are disjoint and together hold all of them: a file that is
 * not in the durations still runs, in the shard its estimated time puts it in. `source` names the durations in the log.
 */
function filesOfShard(files, root, { index, count }, durations, source) {
    const pathOf = file => path.relative(root, file.moduleId).split(path.sep).join('/');
    // a file can run in two projects (one that tests/core/replays.json names in `on_core` does): the key is the project and the path
    const keyOf = file => `${file.project.name}:${pathOf(file)}`;
    const by_key = new Map(files.map(file => [keyOf(file), file]));
    // the durations are keyed by path: a file's seconds are its path's, in each project it runs in
    const path_seconds = secondsOf([...new Set(files.map(pathOf))], durations);
    const shards = assignShards([...by_key].map(([key, file]) => ({ key, seconds: path_seconds.get(pathOf(file)) })), count);
    const dealt = shards.reduce((n, shard) => n + shard.length, 0);
    if (by_key.size !== files.length || dealt !== files.length) {
        throw new Error(`The shards hold ${dealt} test files of ${files.length} (${by_key.size} distinct): none may be missed or run twice`);
    }
    const mine = shards[index - 1];
    const unknown = [...by_key].filter(([, file]) => durations[pathOf(file)] === undefined).map(([key]) => key);
    const selected_label = mine.length === 1 ? ` (${pathOf(by_key.get(mine[0].key))})` : '';
    console.log(`Shard ${index} of ${count}: ${mine.length} of ${files.length} test files${selected_label}, about ${Math.round(estimatedSeconds(mine))} s of tests (the slowest shard: `
        + `${Math.round(Math.max(...shards.map(shard => estimatedSeconds(shard))))} s)`
        + (unknown.length > 0 ? `; not in ${source}, counted as the median: ${unknown.join(', ')}` : ''));
    return mine.map(item => by_key.get(item.key));
}

/** Whether the command names test files. Vitest keeps the filters here for all its commands, but not in its types */
const hasFileFilter = ({ _cliFilters }) => Boolean(_cliFilters?.length);

/**
 * Gives the files back that a sequencer is about to sort, and lets the run fail when a project ran none of its tests in this shard: Vitest
 * passes a file whose tests are all skipped, so a suite that skips itself would look like one that passed. Only `--shard` (CI) asks for
 * this, and a file filter or a name filter leaves tests out on purpose. `vitest` is the instance the sequencer belongs to.
 *
 * It looks when Vitest closes, after the reporters wrote their files, whatever reporters the command line gives.
 */
function mustRunTests(vitest, files) {
    const { shard, testNamePattern } = vitest.config;
    if (!shard || testNamePattern || hasFileFilter(vitest.config)) return files;
    const names = new Set(files.map(file => file.project.name));
    vitest.onClose(() => {
        const modules = vitest.state.getTestModules();
        for (const name of names) {
            const own = modules.filter(module => module.project.name === name);
            // a file that failed, or did not come to its end, made the run fail already, with a message of its own
            if (own.some(module => !['passed', 'skipped'].includes(module.state()))) continue;
            if (own.some(module => [...module.children.allTests()].some(test => test.result().state === 'passed'))) continue;
            vitest.logger.error(`Shard ${shard.index} of ${shard.count} executed no test of the project${name && ` ${name}`}: every test of its files here is skipped`);
            process.exitCode = 1;
        }
    });
    return files;
}

module.exports = { estimatedSeconds, assignShards, secondsOf, filesOfShard, hasFileFilter, mustRunTests };
