// @vitest-environment happy-dom
import { answerPlan, finishTask, generate, initialize, latest, selectionClock, workers } from '@/test/simulationWorkerHarness';
import { expect, it } from 'vitest';
import type { ClockAlternativeView } from '@/worker/resultTypes';

it('picks the eight-swing clock at the Stone Brick plan’s original slot before sixteen', async () => {
    await initialize(true);
    const { planClockAlternatives } = await import('clock-generator');
    const { config_paths } = await import('../../../../clock-generator/dist/config/config-paths.js');
    const { loadConfigFromFile } = await import('../../../../clock-generator/dist/config/loader.js');
    const build = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
    const plan = planClockAlternatives(build, { search_stage: 'find', logger: { log() {}, warn() {}, error() {}, debug() {} } });
    const tasks = plan.tasks.filter(task => !task.explored);
    expect(tasks[87].id).toBe('swings-16');
    expect(tasks[95].id).toBe('swings-8');
    generate(build);
    const run_id = answerPlan(tasks, null, { context: plan.context });
    const requested = () => workers.flatMap(w => w.requests('task')).filter(m => m.runId === run_id).map(m => m.taskId);
    const finish = (id: string, clocks: ClockAlternativeView[] | null) =>
        finishTask(run_id, id, clocks && { signature: id, alternatives: clocks });
    for (const id of plan.context.initial_task_ids!) {
        if (id === 'swings-8') break;
        expect(requested()).toContain(id);
        finish(id, null);
    }
    expect(requested()).toContain('swings-8');
    expect(requested()).not.toContain('swings-16');
    finish('swings-8', [selectionClock('swings-8', 8)]);
    expect(latest().find_note).toMatchObject({ slot: { id: 'swings-8', index: 96 }, clock: 'swings-8' });
    expect(latest().deferred_find).toContain('swings-16');
});
