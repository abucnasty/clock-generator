import { useMemo } from 'react';
import { featureContext } from '@/hooks/featureContext';
import type { FoundOrbit } from 'clock-generator/browser';
import type { RankingModelId } from 'clock-generator/light';
import type { useSimulationWorker } from '@/features/generation';
import { buildPictureOf, keptPictureOf, type PicturedLayout } from '@/utils/layoutBuildPicture';
import type { LayoutLists } from '@/utils/layoutOf';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import type { Problem } from '@/utils/firstProblem';
import type { Advisory } from '@/utils/advisory';

/** What Results reads of the worker, by the worker's own names */
type ResultsSimulation = Pick<ReturnType<typeof useSimulationWorker>, 'run_stats' | 'generation_assumptions' | 'generated_for' | 'is_running' | 'error'
    | 'alternatives' | 'display_ranking_model' | 'selectDisplayRankingModel' | 'selected_alternative_index' | 'selectAlternative' | 'recommended_index' | 'pending_alternatives' | 'find_previews'
    | 'skipped_searches' | 'not_made' | 'searched_deeper' | 'blueprint_string' | 'fuel_view' | 'shift_options' | 'swing_backoff_report'
    | 'logs' | 'clearLogs' | 'stopped_early' | 'pick_gone'>
    & Partial<Pick<ReturnType<typeof useSimulationWorker>, 'longer_check_run' | 'runLongerCheck' | 'stopLongerCheck' | 'validation'>>;

export interface ResultsProviderProps {
    active: boolean;
    simulation: ResultsSimulation;
    /** The install dialog; the build the clocks are for and the engine's regions draw a small picture beside each row of the wiring reference */
    install: { open: boolean; build?: LayoutLists | null; orbits?: FoundOrbit[] | null; onOpen: () => void; onClose: () => void };
    /** The open build where it is edited on its layout: its results show the picture that the clocks were made for. Null for one that is edited in the form */
    layout?: PicturedLayout | null;
    /** Whether an incoming build is loading, so Result actions explain why they are off */
    incoming_loading?: boolean;
    /** Every Copy button shares one copy, its label, and says "Copied" for a moment after any of them copied */
    copy: { label: string; copied: boolean; onCopy: () => void };
    /** Search deeper: `kept_on` is "Search for fewer wake-ups" in the form; `blocked_by` says why it is off, as Generate says it */
    search: { kept_on: boolean; can_search_deeper: boolean; blocked_by: Problem | null; onSearchDeeper: (keepOn: boolean) => void };
    /** What the clocks were made for while the build has changed since (null when not), what changed, and Generate from the banner */
    stale: { stale_for: GeneratedFor | null; changes: string[]; can_generate: boolean; onGenerate: () => void };
    /** ⋮ > Developer tools, or `?debug`: logging controls at the end of the page */
    developer: { tools: boolean; stream_logs: boolean; onStreamLogsChange: (stream: boolean) => void };
    /** The Build check's advisories that can explain the run's error, shown beside it */
    error_advisories?: readonly Advisory[];
    onReviewInserter?: (id: number) => void;
}

/**
 * The picture beside the clocks of a build on its layout: the one kept with them, so an edit after Generate does not change
 * it. Clocks that came without one that can be read have that of the open build while they are for it. Null: the build is
 * drawn from the rows that the clocks were made for, as every build of the form is.
 */
function useBuildPicture({ layout, generated_for, stale }: { layout: PicturedLayout | null; generated_for: GeneratedFor | null; stale: boolean }) {
    const is_layout = layout !== null;
    const kept = useMemo(() => is_layout ? buildPictureOf(generated_for?.picture) : null, [is_layout, generated_for]);
    const open = kept === null && generated_for !== null && !stale ? layout : null;
    return useMemo(() => kept ?? (open === null ? null : buildPictureOf(keptPictureOf(open))), [kept, open]);
}

export function useWorkspaceState({ active, simulation: s, install, layout = null, incoming_loading = false, copy, search, stale, developer, error_advisories }: ResultsProviderProps) {
    const build_picture = useBuildPicture({ layout, generated_for: s.generated_for, stale: stale.stale_for !== null });
    return useMemo(() => ({ active, run_stats: s.run_stats, generation_assumptions: s.generation_assumptions, generated_for: s.generated_for, is_running: s.is_running,
        error: s.error, alternatives: s.alternatives, display_ranking_model: s.display_ranking_model, selected_alternative_index: s.selected_alternative_index, recommended_index: s.recommended_index,
        pending_alternatives: s.pending_alternatives, find_previews: s.find_previews, skipped_searches: s.skipped_searches, not_made: s.not_made, searched_deeper: s.searched_deeper,
        blueprint_string: s.blueprint_string, fuel_view: s.fuel_view, shift_options: s.shift_options, swing_backoff_report: s.swing_backoff_report,
        stopped_early: s.stopped_early, pick_gone: s.pick_gone, longer_check_run: s.longer_check_run ?? null, is_validating: s.validation?.status === 'running',
        install_open: install.open, install_build: install.build, install_orbits: install.orbits, build_picture, incoming_loading, copy_label: copy.label, copied: copy.copied,
        kept_on: search.kept_on, can_search_deeper: search.can_search_deeper, search_deeper_blocked_by: search.blocked_by,
        stale_for: stale.stale_for, changes: stale.changes, can_generate: stale.can_generate,
        developer_tools: developer.tools, error_advisories }), [
        active, s.run_stats, s.generation_assumptions, s.generated_for, s.is_running, s.error, s.alternatives, s.display_ranking_model, s.selected_alternative_index,
        s.recommended_index, s.pending_alternatives, s.find_previews, s.skipped_searches, s.not_made, s.searched_deeper, s.blueprint_string, s.fuel_view,
        s.shift_options, s.swing_backoff_report, s.stopped_early, s.pick_gone, s.longer_check_run, s.validation?.status, install.open, install.build, install.orbits, build_picture, incoming_loading, copy.label, copy.copied,
        search.kept_on, search.can_search_deeper, search.blocked_by, stale.stale_for, stale.changes, stale.can_generate, developer.tools,
        error_advisories,
    ]);
}

type ResultsState = ReturnType<typeof useWorkspaceState>;

export interface ResultsActions {
    selectAlternative: (index: number) => void;
    selectDisplayRankingModel: (model: RankingModelId) => void;
    runLongerCheck?: (index: number) => void;
    stopLongerCheck?: () => void;
    clearLogs: () => void;
    onInstall: () => void;
    onInstallClose: () => void;
    onCopy: () => void;
    onSearchDeeper: (keepOn: boolean) => void;
    onGenerate: () => void;
    onStreamLogsChange: (stream: boolean) => void;
    onReviewInserter?: (id: number) => void;
}

export const [ResultsStateContext, useResultsState] = featureContext<ResultsState>('Results');
export const [ResultsActionsContext, useResultsActions] = featureContext<ResultsActions>('Results');
export const [ResultsLogContext, useResultsLog] = featureContext<{ logs: ResultsSimulation['logs']; stream_logs: boolean }>('Results');
