import { Alert, Box, Paper, Typography, useTheme } from '@mui/material';
import { ItemMap } from 'clock-generator/light';
import { JudgedStartContext } from '../../hooks/useJudgedStart';
import { judgedStartOf } from '../../utils/judgedStart';
import type {
    FoundOrbit,
    LogMessage,
    SwingBackoffReport,
} from 'clock-generator/browser';
import type { ClockAlternativeView, FuelViewData, GenerationAssumptions, ShiftOptionsView } from '../../worker/types';
import { startCheckSummary } from '../../utils/modelAssumptions';
import { DeeperSearchNotice } from '../../components/DeeperSearchNotice';
import { InstallClockDialog } from '../../components/InstallClockDialog';
import type { LayoutLists } from '../../utils/layoutOf';
import { DeveloperToolsPanel } from '../../components/DeveloperToolsPanel';
import { StaleResultsBanner } from '../../components/StaleResultsBanner';
import { RunNotes } from '../../components/RunNotes';
import { ModelChecks } from '../../components/ModelChecks';
import { DetailsPanel } from '../../components/DetailsPanel';
import { InserterAssumptions } from '../../components/InserterAssumptions';
import { notesOf, DIAGNOSTICS_COPY } from '../../utils/diagnostics';
import { TimingResults } from './timing/TimingResults';
import type { GeneratedFor } from '../../utils/resultsStaleness';
import { ClockRail } from './timing/ClockRail';
import { statusOf } from '../../utils/clockSummary';
import { partitionClockRows } from '../../utils/recommendedClock';
import { useGameNames } from '../../hooks/useGameNames';
import { deeperSearchNoticeOf } from '../../utils/deeperSearch';
import { generationStatsLine, type RunStats } from '../../utils/nerdStats';
import type { Problem } from '../../utils/firstProblem';

interface ResultsWorkspaceProps {
    active: boolean;
    install_open: boolean;
    /** The build the clocks are for, and what the engine found of its regions: the install dialog draws a small picture of it beside each row of the wiring reference */
    install_build?: LayoutLists | null;
    install_orbits?: FoundOrbit[] | null;
    onInstallClose: () => void;
    onInstall: () => void;
    copy_label: string;
    generated_for: GeneratedFor | null;
    run_stats?: RunStats;
    generation_assumptions: GenerationAssumptions | null;
    is_running: boolean;
    error: string | null;
    alternatives: ClockAlternativeView[];
    selected_index: number;
    onSelect: (index: number) => void;
    /** The clock the selection rule picks; null while there are none */
    recommended_index: number | null;
    pending: string[];
    find_previews?: import('clock-generator/browser').FindPreviewEntry[];
    skipped_searches: string[];
    /** The latest generation ran the slower searches because it asked for them */
    searched_deeper: boolean;
    /** "Search for fewer wake-ups" is on in the form */
    kept_on: boolean;
    /** False whenever Generate would be disabled */
    can_search_deeper: boolean;
    /** Why Search deeper is off, as Generate says it; null when it is on or a run is going */
    search_deeper_blocked_by: Problem | null;
    /** Generates again with the slower searches; `keepOn` also turns the switch on in the form */
    onSearchDeeper: (keepOn: boolean) => void;
    blueprint_string: string | null;
    /** Fuel use and the exported fuel clocks of the selected clock; null when no inserter only fills a fuel slot */
    fuel_view: FuelViewData | null;
    shift_options: ShiftOptionsView | null;
    swing_backoff_report: SwingBackoffReport | null;
    /** ⋮ > Developer tools, or `?debug`: logging controls at the end of the page. */
    developer_tools: boolean;
    logs: LogMessage[];
    stream_logs: boolean;
    onStreamLogsChange: (stream: boolean) => void;
    onClearLogs: () => void;
    /** What the clocks were made for, while the build has changed since. Null when not */
    stale_for: GeneratedFor | null;
    /** What changed since the clocks were made, for the stale banner */
    changes: string[];
    /** Generate, from the stale banner */
    onGenerate: () => void;
    /** False whenever Generate would be disabled */
    can_generate: boolean;
    /** The clocks shown are of a run the user stopped */
    stopped_early: boolean;
    /** The clock the user picked, which the last run did not make */
    pick_gone: { label: string } | null;
    /** Every Copy button says "Copied" for a moment after any of them copied */
    copied: boolean;
    /** The copy every Copy button shares */
    onCopy: () => void;
    onReviewInserter?: (id: number) => void;
}

/** The generated clocks, their timing views and diagnostics, and the install guide. */
export function ResultsWorkspace(props: ResultsWorkspaceProps) {
    const { itemLabel } = useGameNames();
    const saved = props.generated_for?.config ?? null;
    const has_results = props.alternatives.length > 0 || props.pending.length > 0;
    const selected = props.alternatives[props.selected_index];
    const selectClock = (index: number) => {
        const next = props.alternatives[index];
        if (!next || next === selected) return;
        props.onSelect(index);
    };
    const notice_kind = deeperSearchNoticeOf({
        searches_skipped: props.skipped_searches.length > 0,
        searched_deeper: props.searched_deeper,
        kept_on: props.kept_on,
        is_running: props.is_running,
        stale: props.stale_for !== null,
    });

    // the list shows while there are clocks, or a run that keeps the notice of Search deeper (and its focus) on the page
    const notes = selected && notesOf(selected);
    const search = notice_kind !== 'none' && <DeeperSearchNotice kind={notice_kind}
        recommended_label={props.recommended_index === null ? null : props.alternatives[props.recommended_index]?.label ?? null}
        can_search_deeper={props.can_search_deeper} blocked_by={props.search_deeper_blocked_by} onSearchDeeper={props.onSearchDeeper} />;
    const diagnostics_attention = Boolean(props.fuel_view || (props.swing_backoff_report?.triggered && props.swing_backoff_report.stable_terminal_swing_count === null));
    const generation_stats = generationStatsLine(props.run_stats);
    const has_previews = (props.find_previews?.length ?? 0) > 0;
    const list_shown = has_results || generation_stats !== null || has_previews || notice_kind === 'searching';
    // below md (phones and tablets in portrait) Results is one column that scrolls with the page
    const narrow = useTheme().breakpoints.down('md');
    return (
        // the texts of the shown clocks name the start they were judged from, not the one the form holds now
        <JudgedStartContext.Provider value={judgedStartOf(saved?.overrides)}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - var(--app-header-height, 48px) - var(--footer-height, 0px) - 12px)', minHeight: 0, [narrow]: { height: 'auto' } }}>
            {props.stale_for !== null && has_results && (
                <StaleResultsBanner generated_for={props.stale_for} changes={props.changes} onGenerate={props.onGenerate} can_generate={props.can_generate} />
            )}

            {props.error && (
                <Alert severity="error" sx={{ mb: 2 }}>
                    {props.error}
                </Alert>
            )}

            {!props.is_running && has_results && <RunNotes stopped_early={props.stopped_early} pick_gone={props.pick_gone} />}
            {!has_results && props.generation_assumptions && <Typography variant="body2" data-start-assumption>{startCheckSummary([], props.generation_assumptions)}</Typography>}

            {!has_results && !has_previews && !props.is_running && !props.error && (
                <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="text.secondary">
                        {props.generation_assumptions ? 'This run made no clocks. Check the build or generate again.' : 'Nothing generated yet. Press Generate to make clocks for your build.'}
                    </Typography>
                </Paper>
            )}

            {has_results && selected && <Box data-results-columns sx={{ flex: 1, minHeight: 0, [narrow]: { flex: 'none' } }}>
                <TimingResults active={props.active} alternatives={props.alternatives} selected_index={props.selected_index} onSelect={selectClock} recommended_index={props.recommended_index}
                    search={search} pending={props.pending} generation_stats={generation_stats} find_previews={props.find_previews} diagnostics_attention={diagnostics_attention}
                    details={notes && <>
                        <ModelChecks selected={selected} generation={props.generation_assumptions} swing_backoff_report={props.swing_backoff_report}
                            assumptions={saved && <InserterAssumptions inserters={saved.inserters} detailed />} />
                        <DetailsPanel insights={notes.overview} nothing={notes.diagnostics ? DIAGNOSTICS_COPY.overviewNothing : undefined}
                            fuel_view={props.fuel_view} shift_options={props.shift_options} swing_backoff_report={props.swing_backoff_report} inserters={saved?.inserters}
                            made_by={selected.madeBy}
                            onReviewInserter={props.stale_for === null ? props.onReviewInserter : undefined} />
                    </>}
                    config={saved} running={props.is_running} onInstall={props.blueprint_string ? props.onInstall : undefined} />
            </Box>}
            {list_shown && !selected && <Box sx={{ flex: 1, minHeight: 0, maxWidth: 312 }}>
                <ClockRail search={search} pending={props.pending} generation_stats={generation_stats} find_previews={props.find_previews}
                    ranked={partitionClockRows(props.alternatives, { isStable: clock => statusOf(clock).kind === 'stable' })}
                    selected_index={-1} compare_index={null} recommended_index={null} onSelect={selectClock}
                    config={saved} styles={new ItemMap()} itemLabel={itemLabel} />
            </Box>}

            {selected && <InstallClockDialog open={props.install_open} onClose={props.onInstallClose}
                selected={selected} blueprint_string={props.blueprint_string} stale_for={props.stale_for}
                copy_label={props.copy_label} copied={props.copied} onCopy={props.onCopy}
                build={props.install_build} orbits={props.install_orbits} />}

            {/* Debug logging remains opt-in; timelines are available in the normal workspace. */}
            {props.developer_tools && (
                <DeveloperToolsPanel
                    logs={props.logs}
                    stream_logs={props.stream_logs}
                    onStreamLogsChange={props.onStreamLogsChange}
                    onClearLogs={props.onClearLogs}
                />
            )}
        </Box>
        </JudgedStartContext.Provider>
    );
}
