import type { useUndoableActions } from './useUndoableActions';
import type { RefObject } from 'react';
import type { Config, InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import type { ItemRef, SetpointReason } from 'clock-generator/light';
import type { BeltFormData, ConfigFormData } from '@/utils/configForm/formData';
import type { useConfigForm } from './build/useConfigForm';
import type { ValidationState } from '@/features/generation';
import type { BuildEntryHandle } from '@/features/import';
import type { buildValidationIssues } from '@/utils/buildValidation';
import type { EntitySelection } from '@/utils/entitySelector';
import type { BuildSection, BuildView } from '@/components/BuildPanel';
import type { WorkflowView } from '@/components/WorkflowBar';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import type { CheckStatus } from '@/utils/checkThenGenerate';
import type { FormLaneFacts, inputLaneEnds } from '@/utils/laneFacts';
import type { useLaneFacts } from '@/hooks/useLaneFacts';
import type { LiveCoverage, RecipeLookup, RepeatedUnitsRecovery } from '@/worker/types';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { useOutputTransfers } from '@/hooks/useOutputTransfers';
import type { useRegionOrbits } from '@/hooks/useRegionOrbits';
import type { BuildLibrary } from './library/libraryTypes';
import type { TargetCounts } from '@/utils/targetCounts';
import type { RateLimitStatus, rateMaxOf } from '@/utils/targetRateLimit';

type OutputTransfers = ReturnType<typeof useOutputTransfers>;
/** The Layout view of an open layout build, as the page moves the user to a place in it */
export interface LayoutEditorHandle {
    show: (target: FocusTarget) => void;
    /** Selects what was selected in another view of the build */
    select: (selection: EntitySelection | null) => void;
}

/**
 * What the Configure view and the page's dialogs read. Functions called while rendering (getRecipeInfo,
 * fixUnavailable, laneFactsOf) are here, not in the actions: they must change with the build they read.
 */
export interface ConfigurationState {
    view: WorkflowView;
    config_view: BuildView;
    section: BuildSection;
    load_notice: string | null;
    config: ConfigFormData;
    /** The open build and its edits where it is saved as its entities, else null */
    layout: ReturnType<typeof useConfigForm>['layout'];
    layout_editor_ref: RefObject<LayoutEditorHandle | null>;
    engine_config: Config;
    error: string | null;
    generation_recovery: RepeatedUnitsRecovery | undefined;
    validation: ValidationState;
    check_status: CheckStatus;
    intro_visible: boolean;
    blank_build: boolean;
    build_entry_ref: RefObject<BuildEntryHandle | null>;
    show_configure_side_layout: boolean;
    show_advanced: boolean;
    advanced_open: boolean;
    library: BuildLibrary;
    target_counts: TargetCounts;
    machines_max: ReturnType<typeof rateMaxOf>;
    rate_limit_status?: RateLimitStatus;
    item_names_composite: string[];
    eligible_outputs: ItemRef[];
    destroyed_item_names: ItemRef[];
    mined_item_names: string[];
    recipe_names: string[];
    setpoint_reason: SetpointReason | null;
    checked_coverage: LiveCoverage | null;
    layout_wait?: { pending: boolean; failures: readonly { kind: 'coverage' | 'rate-limit'; message: string; repeated: boolean }[] };
    busy: boolean;
    note: Problem | null;
    input_ends: ReturnType<typeof inputLaneEnds>;
    lane_facts: ReturnType<typeof useLaneFacts>['facts'];
    drill_configs: NonNullable<ConfigFormData['drills']>['configs'];
    validation_issues: ReturnType<typeof buildValidationIssues>;
    output_transfers: OutputTransfers['transfers'];
    output_generation_issues: OutputTransfers['generationIssues'];
    output_transfers_loading: boolean;
    conversion_recovery: RepeatedUnitsRecovery | undefined;
    conversion_pending: boolean;
    refused_inserter_ids: ReadonlySet<number>;
    region_orbits: ReturnType<typeof useRegionOrbits>;
    /** The entity selected in the diagram and the layout, kept with the build's view */
    entity_selection: EntitySelection | null;
    /** Whether the diagram shows each machine's facts */
    diagram_detailed: boolean;
    /** The selected clock's install while the clocks on screen are for the build as it is, else null */
    layout_install: ClockAlternativeView['install'] | null;
    replaced_count: number;
    getRecipeInfo: RecipeLookup;
    fixUnavailable: (fix: InserterFixOption, issue?: InserterCoverageIssue) => string | null;
    /** The lanes of a belt being edited as the engine reads them; none, only what the belt states shows */
    laneFactsOf: (belt: BeltFormData) => FormLaneFacts | null;
}

type FormActions = Pick<ReturnType<typeof useConfigForm>,
    | 'updateSetpoint' | 'updateOverrides' | 'addMachine' | 'updateMachine' | 'patchMachine' | 'addInserter' | 'updateInserter'
    | 'addBelt' | 'updateBelt' | 'addChest' | 'updateChest' | 'addDrill' | 'updateDrill'>;

/** What the Configure view and the dialogs do to the build. Each keeps its identity and always calls the latest handler */
export interface ConfigurationActions extends FormActions, ReturnType<typeof useUndoableActions> {
    dismissLoadNotice: () => void;
    /** Keeps an untouched empty Layout build or opens a new empty Layout build, hides the card and moves focus */
    handleBuildByHand: () => void;
    dismissIntro: () => void;
    reviewPickup: (id: number) => void;
    editOutputInserter: (id: number) => void;
    applyResearchProfile: (next: ConfigFormData, message: string, asked: ConfigFormData) => void;
    setConfigView: (view: BuildView) => void;
    chooseSection: (next: BuildSection) => void;
    setAdvancedOpen: (open: boolean) => void;
    handleInserterFix: (issue: InserterCoverageIssue, fix: InserterFixOption) => void;
    goToTarget: (target: FocusTarget) => void;
    handleConvertRepeatedUnit: () => void;
    fixOutputRoute: (machine_id: number, item: ItemRef) => void;
    openDiagramFullscreen: () => void;
    selectEntity: (selection: EntitySelection | null) => void;
    setDiagramDetailed: (detailed: boolean) => void;
    handleCheckOnly: () => void;
}
