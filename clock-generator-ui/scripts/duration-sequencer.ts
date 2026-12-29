import { relative, sep } from 'node:path'
import type { BaseSequencer, TestSpecification } from 'vitest/node'
import { filesOfShard, mustHaveFiles, mustRunTests } from 'clock-generator/test-shards'
import durations from './test-durations.json' with { type: 'json' }

/**
 * `--shard` deals the test files out by their measured seconds, as in the engine's tests. test-durations.json holds them by
 * path, for the unit and the sample tests; refresh it with clock-generator/scripts/ci/update-page-durations.js. The base class
 * comes from the caller, so that the Vite configuration loads Vitest for tests only. Where CI sets TESTS_REQUIRED=1, a run also has
 * to execute tests (clock-generator/ci/shards.cjs).
 */
export const durationSequencer = (base_sequencer: typeof BaseSequencer) => class extends base_sequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    mustHaveFiles(this.ctx, files)
    const { root, shard } = this.ctx.config
    // only those of this run: the median of the unit tests must not stand in for a new sample test
    const here = new Set(files.map(file => relative(root, file.moduleId).split(sep).join('/')))
    return filesOfShard(files, root, shard!, Object.fromEntries(Object.entries(durations).filter(([file]) => here.has(file))), 'scripts/test-durations.json')
  }

  /** The files that Vitest is about to run: those of the shard */
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return super.sort(mustRunTests(this.ctx, files))
  }
}
