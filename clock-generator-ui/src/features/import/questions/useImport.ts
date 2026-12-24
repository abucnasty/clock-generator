import { featureContext } from '@/hooks/featureContext';
import type { GroundInserter, ImportInputs } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import type { UnitOutline } from '@/utils/layoutRegions';
import type { PastedBlueprint } from '@/worker/types';

/** What the import panel shows: the paste, its answers and the choices around it */
export interface ImportPanelState {
    pasted: PastedBlueprint;
    profiles: readonly { id: string; name: string; is_template: boolean }[];
    profile_id: string;
    answers: ImportInputs['answers'];
    /** Set by the panel: opens the first open question or rate entry and moves the focus to it, for the footer's cause */
    first_blocker?: { current: (() => void) | null };
    /** Something other than a question keeps Import off (a setpoint to correct, a refusal): the settings are not Ready to import */
    blocked?: boolean;
    filter_edits?: ImportInputs['inserterFilters'];
    item_names: readonly string[];
    /** What a drill can mine: the solid resources, offered to a question of what a drill mines */
    mined_item_names?: readonly string[];
    unit_outline?: UnitOutline | null;
    ground_inserters?: readonly GroundInserter[];
    requested_product?: ItemRef | null;
    product_scope?: readonly number[];
    /** The paste's text: rate entries belong to it */
    paste_key?: string;
    /** The import is being asked again: what is shown is the last answer, and forward moves wait */
    checking?: boolean;
    /** The setpoint's copies the import is asked with */
    copies?: number;
}

/** What the import panel changes. An optional action that is absent turns its control off (the part picker, the filter checks). */
export interface ImportPanelActions {
    onProfileChange: (id: string) => void;
    onAnswer: (key: string, value: string | ItemRef | null) => void;
    /** Takes an answer away: the import's default or assumption applies again (Use default, a cleared supply). An answer of null is not that: it says that a lane is empty */
    onClearAnswer: (key: string) => void;
    /** Takes away answers whose question no longer applies, so the next ask does not send them */
    onStaleAnswers?: (keys: readonly string[]) => void;
    onFilterEdit?: (entity: number, items: ItemRef[]) => void;
    /** Asks the import for a selection of unit keys (none: the whole paste); the picker is offered only where this is given */
    onSelectUnits?: (units: readonly number[]) => void;
    onSelectProduct?: (item: ItemRef | null) => void;
    onRateDraftsChange?: (count: number) => void;
}

export const [ImportStateContext, useImportState] = featureContext<ImportPanelState>('Import');
export const [ImportActionsContext, useImportActions] = featureContext<ImportPanelActions>('Import');
