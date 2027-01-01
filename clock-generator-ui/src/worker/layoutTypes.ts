import type { BeltDropLanding, BeltTargetRate, Config, ImportInputs, ImportProblem, LayoutBuild, LayoutBuildOutcome, PasteChoices, SetpointLimits } from 'clock-generator/browser';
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
    /** What the edits need of the game data: the same for every build */
    | { kind: 'layout-edit-data' }
    /** Machines and drills that limit the build's setpoint under equal target shares */
    | { kind: 'layout-setpoint-limits'; config: Config }
    /** Items per second carried by each belt and lane at the build's setpoint */
    | { kind: 'layout-belt-target-rates'; config: Config; drop_landings?: readonly BeltDropLanding[] };


export interface LayoutAnswers {
    'layout-read': LayoutBuildOutcome;
    'layout-of-paste': LayoutBuild | { kind: 'problem'; problem: ImportProblem };
    'layout-edit-data': EditData;
    'layout-setpoint-limits': SetpointLimits;
    'layout-belt-target-rates': BeltTargetRate[];
}


/** What a read gave; `failed` when the worker gave no answer, which says nothing about the build */
export type LayoutRead = LayoutBuildOutcome | { kind: 'failed'; message: string };
