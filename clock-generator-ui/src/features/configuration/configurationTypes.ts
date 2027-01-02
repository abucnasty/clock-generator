import type { RefObject } from 'react';
import type { Config } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { useConfigForm } from './build/useConfigForm';
import type { ValidationState } from '@/features/generation';
import type { BuildEntryHandle } from '@/features/import';
import type { buildValidationIssues } from '@/utils/buildValidation';
import type { EntitySelection } from '@/utils/entitySelector';
import type { BuildView } from '@/utils/buildView';
import type { WorkflowView } from '@/components/WorkflowBar';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import type { CheckStatus } from '@/utils/checkThenGenerate';
import type { useLaneFacts } from '@/hooks/useLaneFacts';
import type { LiveCoverage, RecipeLookup } from '@/worker/types';
import type { useOutputTransfers } from '@/hooks/useOutputTransfers';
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
 * What the Configure view and the page's dialogs read. Functions called while rendering (`getRecipeInfo`) are here,
 * not in the actions: they must change with the build they read.
 */
export interface ConfigurationState {
    view: WorkflowView;
    config_view: BuildView;
    load_notice: string | null;
    config: ConfigFormData;
    /** The open build and its edits where it is saved as its entities, else null */
    layout: ReturnType<typeof useConfigForm>['layout'];
    layout_editor_ref: RefObject<LayoutEditorHandle | null>;
    engine_config: Config;
    error: string | null;
    validation: ValidationState;
    check_status: CheckStatus;
    intro_visible: boolean;
    build_entry_ref: RefObject<BuildEntryHandle | null>;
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
    checked_coverage: LiveCoverage | null;
    layout_wait?: { pending: boolean; failures: readonly { kind: 'coverage' | 'rate-limit'; message: string; repeated: boolean }[] };
    busy: boolean;
    note: Problem | null;
    lane_facts: ReturnType<typeof useLaneFacts>['facts'];
    drill_configs: NonNullable<ConfigFormData['drills']>['configs'];
    validation_issues: ReturnType<typeof buildValidationIssues>;
    output_transfers: OutputTransfers['transfers'];
    output_generation_issues: OutputTransfers['generationIssues'];
    output_transfers_loading: boolean;
    refused_inserter_ids: ReadonlySet<number>;
    /** The entity selected in the diagram and the layout, kept with the build's view */
    entity_selection: EntitySelection | null;
    /** Whether the diagram shows each machine's facts */
    diagram_detailed: boolean;
    replaced_count: number;
    getRecipeInfo: RecipeLookup;
}

type BuildActions = Pick<ReturnType<typeof useConfigForm>, 'updateSetpoint' | 'updateOverrides'>;

/** What the Configure view and the dialogs do to the build. Each keeps its identity and always calls the latest handler */
export interface ConfigurationActions extends BuildActions {
    dismissLoadNotice: () => void;
    /** Keeps an untouched empty Layout build or opens a new empty Layout build, hides the card and moves focus */
    handleBuildByHand: () => void;
    dismissIntro: () => void;
    setConfigView: (view: BuildView) => void;
    setAdvancedOpen: (open: boolean) => void;
    goToTarget: (target: FocusTarget) => void;
    openDiagramFullscreen: () => void;
    selectEntity: (selection: EntitySelection | null) => void;
    setDiagramDetailed: (detailed: boolean) => void;
    handleCheckOnly: () => void;
}
