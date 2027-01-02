import type { BeltRateHints, BeltTargetRate, Config, ImportInputs, ImportProblem, LayoutBuild, LayoutBuildOutcome, LayoutBuildRead, PasteChoices, SetpointLimits, SuggestedTarget } from 'clock-generator/browser';
import type { EditData } from 'clock-generator/light';

/**
 * What the page asks of a build that is saved as its entities. A new request goes here and into
 * `answerLayoutQuery` (./layoutQueries), and nowhere else.
 */
export type LayoutQuery =
    /** The rows, questions and numbers of a build. It takes any value, so it is also the check of a saved text or a file */
    | { kind: 'layout-read'; build: unknown }
    /** The build of a pasted text, with the answers in `inputs` */
    | { kind: 'layout-of-paste'; text: string; inputs: ImportInputs; choices: PasteChoices }
    /** Imports a pasted blueprint once without a setpoint item, takes its suggested setpoint, writes the Layout build and reads it */
    | { kind: 'layout-paste'; text: string; research: ImportInputs['research'] }
    /** What the edits need of the game data: the same for every build */
    | { kind: 'layout-edit-data' }
    /** Machines and drills that limit the build's setpoint under equal target shares */
    | { kind: 'layout-setpoint-limits'; config: Config }
    /** Items per second carried by each belt and lane at the build's setpoint */
    | { kind: 'layout-belt-target-rates'; config: Config; hints?: BeltRateHints };


export type LayoutPasteAnswer =
    /** `circuits_removed`: the blueprint had circuit wires or combinators, of which the build keeps none */
    | { kind: 'pasted'; build: LayoutBuild; read: LayoutBuildRead; suggestion: SuggestedTarget | null; circuits_removed: boolean }
    | { kind: 'problem'; problem: ImportProblem; entity_number?: number };


export interface LayoutAnswers {
    'layout-read': LayoutBuildOutcome;
    'layout-of-paste': LayoutBuild | { kind: 'problem'; problem: ImportProblem };
    'layout-paste': LayoutPasteAnswer;
    'layout-edit-data': EditData;
    'layout-setpoint-limits': SetpointLimits;
    'layout-belt-target-rates': BeltTargetRate[];
}


/** What a read gave; `failed` when the worker gave no answer, which says nothing about the build */
export type LayoutRead = LayoutBuildOutcome | { kind: 'failed'; message: string };
