import {
    importBlueprint,
    layoutBuildOfPaste,
    readLayoutBuild,
    type FactorioData,
    type ImportInputs,
    type LayoutBuild,
    type ReadyBuildRead,
} from 'clock-generator/browser';

export interface ExampleAnswers extends ImportInputs {
    setpoint: NonNullable<ImportInputs['setpoint']> & {
        items_per_second: LayoutBuild['setpoint']['items_per_second'];
        counts?: LayoutBuild['setpoint']['counts'];
    };
}

export interface BuiltExampleLayout {
    build: LayoutBuild;
    read: ReadyBuildRead;
    counts: {
        copies: number;
        machines: number;
        inserters: number;
        belts: number;
        chests: number;
    };
}

export const exampleBlueprintPath = (sample_path: string): string => sample_path.replace(/\.json$/, '-build.blueprint');
export const exampleAnswersPath = (sample_path: string): string => sample_path.replace(/\.json$/, '-build.answers');

/**
 * Builds an example's editable Layout build from its committed blueprint and stored answers, then reads it back with
 * the engine to verify it is ready with no open questions. Throws on any import problem, refusal, partial read or open question.
 */
export function buildExampleLayout(
    id: string,
    blueprint_text: string,
    inputs: ExampleAnswers,
    data: FactorioData,
): BuiltExampleLayout {
    const trimmed = blueprint_text.trim();
    const pasted = importBlueprint(trimmed, inputs, data);
    if (pasted.kind !== 'build') {
        throw new Error(`example layout ${id}: blueprint import failed (${pasted.problem})`);
    }
    const build = layoutBuildOfPaste(trimmed, inputs, pasted, data, {
        items_per_second: inputs.setpoint.items_per_second,
        ...(inputs.setpoint.counts !== undefined && { counts: inputs.setpoint.counts }),
    });
    if ('kind' in build) {
        throw new Error(`example layout ${id}: layout build failed (${build.problem})`);
    }
    const read = readLayoutBuild(build, data);
    if (read.kind !== 'read') {
        const why = read.kind === 'refused' ? read.reason : read.problem;
        throw new Error(`example layout ${id}: layout read failed (${read.kind}: ${why})`);
    }
    if (read.status !== 'ready') {
        throw new Error(`example layout ${id}: layout read is partial (${read.missing.length} open blockers)`);
    }
    if (read.build.questions.length > 0) {
        throw new Error(`example layout ${id}: layout read has ${read.build.questions.length} open question(s)`);
    }
    return {
        build,
        read,
        counts: {
            copies: build.setpoint.copies,
            machines: read.build.machines.length,
            inserters: read.build.inserters.length,
            belts: read.build.belts.length,
            chests: read.build.chests.length,
        },
    };
}
