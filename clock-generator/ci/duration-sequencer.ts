import fs from 'node:fs';
import path from 'node:path';
import { BaseSequencer } from 'vitest/node';
import type { TestSpecification } from 'vitest/node';
import { filesOfShard, hasFileFilter, mustRunTests } from './shards.cjs';

/**
 * Seconds each test file took on a CI runner, keyed by path from this package: one file for each project that CI shards
 * (the generation tests and the unit tests)
 */
const durations_files: Record<string, string> = {
    generation: path.join(__dirname, 'generation-durations.json'),
    unit: path.join(__dirname, 'unit-durations.json'),
};

/**
 * Vitest's `--shard` gives each shard files by the hash of their paths, so one shard can get the two slowest files and the
 * job's wall time is that shard's. This sequencer deals the files out by their measured duration instead (shards.cjs); the sorting
 * inside a shard is vitest's own.
 * Refresh the durations with scripts/ci/update-generation-durations.js.
 *
 * Vitest passes over a selected project that has no test file as long as another one has some, so CI would not notice that all tests
 * of a project are gone. A run with `--shard` fails then, and also when a project ran none of its tests in the shard (shards.cjs).
 */
export default class DurationSequencer extends BaseSequencer {
    override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
        await this.refuseEmptyProjects(files);
        // the durations of the projects whose files are dealt out: the median of one project must not stand in for another's
        const names = [...new Set(files.map(spec => spec.project.name))].filter(name => durations_files[name]);
        const durations: Record<string, number> = Object.assign({}, ...names.map(name => JSON.parse(fs.readFileSync(durations_files[name], 'utf8'))));
        return filesOfShard(files, this.ctx.config.root, this.ctx.config.shard!, durations, names.map(name => `ci/${path.basename(durations_files[name])}`).join(' or '));
    }

    /** Vitest sorts the files that it is about to run, those of the shard */
    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
        return super.sort(mustRunTests(this.ctx, files));
    }

    private async refuseEmptyProjects(files: TestSpecification[]): Promise<void> {
        // a file filter leaves projects out on purpose
        if (hasFileFilter(this.ctx.config)) return;
        const with_files = new Set(files.map(spec => spec.project.name));
        const empty: string[] = [];
        for (const project of this.ctx.projects.filter(({ name }) => !with_files.has(name))) {
            // `--changed` leaves files out as well: only a project that has none at all is empty
            const { testFiles, typecheckTestFiles } = await project.globTestFiles();
            if (testFiles.length + typecheckTestFiles.length === 0) empty.push(project.name);
        }
        if (empty.length > 0) throw new Error(`No test file in the project ${empty.join(', ')}: every selected project of a sharded run needs one`);
    }
}
