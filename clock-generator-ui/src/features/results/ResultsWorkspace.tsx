import { memo, type ReactNode } from 'react';
import { Alert, Box, Paper, Typography, useTheme } from '@mui/material';
import { closedWindowsRefusal, ItemMap } from 'clock-generator/light';
import { JudgedStartContext } from '@/hooks/useJudgedStart';
import { judgedStartOf } from '@/utils/judgedStart';
import { startCheckSummary } from '@/utils/modelAssumptions';
import { DeeperSearchNotice } from './DeeperSearchNotice';
import { InstallClockDialog } from './copy/InstallClockDialog';
import { DeveloperToolsPanel } from './DeveloperToolsPanel';
import { StaleResultsBanner } from './StaleResultsBanner';
import { RunNotes } from './details/RunNotes';
import { ModelChecks } from './details/ModelChecks';
import { DetailsPanel } from './details/DetailsPanel';
import { AdvisoryLine } from '@/components/AdvisoryLine';
import { InserterAssumptions } from '@/components/InserterAssumptions';
import { notesOf, DIAGNOSTICS_COPY } from '@/utils/diagnostics';
import { TimingResults } from './timing/TimingResults';
import { LongerCheckControl } from './LongerCheckControl';
import { backwardSchedulingRefusal } from './backwardSchedulingRefusal';
import { ClockRail } from './table/ClockRail';
import { clockTableOf } from './table/clockTable';
import { useGameNames } from '@/hooks/useGameNames';
import { deeperSearchNoticeOf } from '@/utils/deeperSearch';
import { generationStatsLine } from '@/utils/nerdStats';
import { useResultsActions, useResultsState } from './useResults';

/** The generated clocks, their timing views and diagnostics, and the install guide. */
export const ResultsWorkspace = memo(function ResultsWorkspace({ longer_check_action }: { longer_check_action?: ReactNode } = {}) {
    const props = { ...useResultsState(), ...useResultsActions() };
    const { itemLabel } = useGameNames();
    const saved = props.generated_for?.config ?? null;
    const has_results = props.alternatives.length > 0 || props.pending_alternatives.length > 0;
    const selected = props.alternatives[props.selected_alternative_index];
    const selectClock = (index: number) => {
        const next = props.alternatives[index];
        if (!next) return;
        props.selectAlternative(index);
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
    const search = notice_kind !== 'none' && <DeeperSearchNotice kind={notice_kind} />;
    const diagnostics_attention = Boolean(props.fuel_view || (props.swing_backoff_report?.triggered && props.swing_backoff_report.stable_terminal_swing_count === null));
    const generation_stats = generationStatsLine(props.run_stats);
    const no_clock_reason = backwardSchedulingRefusal(props.not_made, props.alternatives);
    const has_previews = (props.find_previews?.length ?? 0) > 0;
    const list_shown = has_results || generation_stats !== null || has_previews || notice_kind === 'searching';
    const default_longer_check_action = selected && props.runLongerCheck && props.stopLongerCheck ? (
        <LongerCheckControl
            selected={selected}
            selected_index={props.selected_alternative_index}
            alternatives={props.alternatives}
            generated_for={props.generated_for}
            is_generating={props.is_running}
            is_validating={props.is_validating}
            is_stale={props.stale_for !== null}
            longer_check_run={props.longer_check_run}
            onRun={props.runLongerCheck}
            onStop={props.stopLongerCheck}
        />
    ) : undefined;
    // below md (phones and tablets in portrait) Results is one column that scrolls with the page
    const narrow = useTheme().breakpoints.down('md');
    return (
        // the texts of the shown clocks name the start they were judged from, not the one the form holds now
        <JudgedStartContext.Provider value={judgedStartOf(saved?.overrides)}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - var(--app-header-height, 48px) - var(--footer-height, 0px) - 12px)', minHeight: 0, [narrow]: { height: 'auto' } }}>
            {has_results && <StaleResultsBanner />}

            {props.error && (
                <Alert severity="error" sx={{ mb: 2 }}>
                    {props.error}
                </Alert>
            )}
            {props.error && props.error_advisories?.map((advisory, index) => <Paper key={index} variant="outlined"
                sx={{ mb: 2, p: 1, borderLeft: 3, borderLeftColor: 'warning.main' }}>
                <AdvisoryLine advisory={advisory} severity="warning" inserters={[]} machines={[]} />
            </Paper>)}

            {!props.is_running && has_results && <RunNotes stopped_early={props.stopped_early} pick_gone={props.pick_gone} clock_selected={selected !== undefined} selected_recommended={selected !== undefined && props.selected_alternative_index === props.recommended_index} />}
            {!has_results && props.generation_assumptions && <Typography variant="body2" data-start-assumption>{startCheckSummary([], props.generation_assumptions)}</Typography>}

            {!has_results && !has_previews && !props.is_running && !props.error && (
                <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="textSecondary">
                        {props.generation_assumptions ? (!props.stopped_early && closedWindowsRefusal(props.not_made)) || 'This run made no clocks. Check the build or generate again.' : 'Nothing generated yet. Press Generate to make clocks for your build.'}
                    </Typography>
                </Paper>
            )}

            {has_results && selected && <Box data-results-columns sx={{ flex: 1, minHeight: 0, [narrow]: { flex: 'none' } }}>
                <TimingResults active={props.active} alternatives={props.alternatives} selected_index={props.selected_alternative_index} onSelect={selectClock} recommended_index={props.recommended_index}
                    ranking_model={props.display_ranking_model} onRankingModelChange={props.selectDisplayRankingModel} longer_check_action={longer_check_action ?? default_longer_check_action}
                    search={search} pending={props.pending_alternatives} generation_stats={generation_stats} no_clock_reason={no_clock_reason} find_previews={props.find_previews} diagnostics_attention={diagnostics_attention}
                    details={notes && <>
                        <ModelChecks selected={selected} generation={props.generation_assumptions} swing_backoff_report={props.swing_backoff_report}
                            assumptions={saved && <InserterAssumptions inserters={saved.inserters} detailed />} />
                        <DetailsPanel insights={notes.overview} nothing={notes.diagnostics ? DIAGNOSTICS_COPY.overviewNothing : undefined}
                            fuel_view={props.fuel_view} shift_options={props.shift_options} swing_backoff_report={props.swing_backoff_report} counts={selected.counts} inserters={saved?.inserters}
                            made_by={selected.madeBy}
                            onReviewInserter={props.stale_for === null ? props.onReviewInserter : undefined} />
                    </>}
                    config={saved} build_picture={props.build_picture} running={props.is_running} onInstall={props.blueprint_string ? props.onInstall : undefined} />
            </Box>}
            {list_shown && !selected && <Box sx={{ flex: 1, minHeight: 0, maxWidth: 312 }}>
                <ClockRail search={search} pending={props.pending_alternatives} generation_stats={generation_stats} no_clock_reason={no_clock_reason} find_previews={props.find_previews}
                    table={clockTableOf(props.alternatives, undefined, props.display_ranking_model)}
                    ranking_model={props.display_ranking_model} onRankingModelChange={props.selectDisplayRankingModel}
                    selected_index={-1} compare_index={null} recommended_index={null} onSelect={selectClock}
                    config={saved} styles={new ItemMap()} itemLabel={itemLabel} />
            </Box>}

            {selected && <InstallClockDialog open={props.install_open} onClose={props.onInstallClose}
                selected={selected} blueprint_string={props.blueprint_string} stale_for={props.stale_for}
                copy_label={props.copy_label} copied={props.copied} onCopy={props.onCopy}
                build={props.install_build} build_picture={props.build_picture} orbits={props.install_orbits} />}

            {/* Debug logging remains opt-in; timelines are available in the normal workspace. */}
            {props.developer_tools && <DeveloperToolsPanel />}
        </Box>
        </JudgedStartContext.Provider>
    );
});
