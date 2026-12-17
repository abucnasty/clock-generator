import { Alert, Box, Paper, Typography, useTheme } from '@mui/material';
import { ItemMap } from 'clock-generator/light';
import { JudgedStartContext } from '../hooks/useJudgedStart';
import { judgedStartOf } from '../utils/judgedStart';
import type {
    FoundOrbit,
    LogMessage,
    SwingBackoffReport,
} from 'clock-generator/browser';
import type { ClockAlternativeView } from '../hooks/useSimulationWorker';
import type { FuelViewData, GenerationAssumptions, ShiftOptionsView } from '../worker/types';
import { startCheckSummary } from '../utils/modelAssumptions';
import { DeeperSearchNotice } from './DeeperSearchNotice';
import { InstallClockDialog } from './InstallClockDialog';
import type { LayoutLists } from '../utils/layoutOf';
import { DeveloperToolsPanel } from './DeveloperToolsPanel';
import { StaleResultsBanner } from './StaleResultsBanner';
import { RunNotes } from './RunNotes';
import { ModelChecks } from './ModelChecks';
import { DetailsPanel } from './DetailsPanel';
import { InserterAssumptions } from './InserterAssumptions';
import { notesOf, DIAGNOSTICS_COPY } from '../utils/diagnostics';
import { TimingResults } from './timing/TimingResults';
import type { GeneratedFor } from '../utils/resultsStaleness';
import { ClockRail } from './timing/ClockRail';
import { statusOf } from '../utils/clockSummary';
import { partitionClockRows } from '../utils/recommendedClock';
import { useGameNames } from '../hooks/useGameNames';
import { deeperSearchNoticeOf } from '../utils/deeperSearch';
import { generationStatsLine, type RunStats } from '../utils/nerdStats';
import type { Problem } from '../utils/firstProblem';

interface ResultsWorkspaceProps {
    installOpen: boolean;
    /** The build the clocks are for, and what the engine found of its regions: the install dialog draws a small picture of it beside each row of the wiring reference */
    installBuild?: LayoutLists | null;
    installOrbits?: FoundOrbit[] | null;
    onInstallClose: () => void;
    onInstall: () => void;
    copyLabel: string;
    generatedFor: GeneratedFor | null;
    runStats?: RunStats;
    generationAssumptions: GenerationAssumptions | null;
    isRunning: boolean;
    error: string | null;
    alternatives: ClockAlternativeView[];
    selectedIndex: number;
    onSelect: (index: number) => void;
    /** The clock the selection rule picks; null while there are none */
    recommendedIndex: number | null;
    pending: string[];
    findPreviews?: import('clock-generator/browser').FindPreviewEntry[];
    skippedSearches: string[];
    /** The latest generation ran the slower searches because it asked for them */
    searchedDeeper: boolean;
    /** "Search for fewer wake-ups" is on in the form */
    keptOn: boolean;
    /** False whenever Generate would be disabled */
    canSearchDeeper: boolean;
    /** Why Search deeper is off, as Generate says it; null when it is on or a run is going */
    searchDeeperBlockedBy: Problem | null;
    /** Generates again with the slower searches; `keepOn` also turns the switch on in the form */
    onSearchDeeper: (keepOn: boolean) => void;
    blueprintString: string | null;
    /** Fuel use and the exported fuel clocks of the selected clock; null when no inserter only fills a fuel slot */
    fuelView: FuelViewData | null;
    shiftOptions: ShiftOptionsView | null;
    swingBackoffReport: SwingBackoffReport | null;
    /** ⋮ > Developer tools, or `?debug`: logging controls at the end of the page. */
    developerTools: boolean;
    logs: LogMessage[];
    streamLogs: boolean;
    onStreamLogsChange: (stream: boolean) => void;
    onClearLogs: () => void;
    /** What the clocks were made for, while the build has changed since. Null when not */
    staleFor: GeneratedFor | null;
    /** What changed since the clocks were made, for the stale banner */
    changes: string[];
    /** Generate, from the stale banner */
    onGenerate: () => void;
    /** False whenever Generate would be disabled */
    canGenerate: boolean;
    /** The clocks shown are of a run the user stopped */
    stoppedEarly: boolean;
    /** The clock the user picked, which the last run did not make */
    pickGone: { label: string } | null;
    /** Every Copy button says "Copied" for a moment after any of them copied */
    copied: boolean;
    /** The copy every Copy button shares */
    onCopy: () => void;
    onReviewInserter?: (id: number) => void;
}

/** The generated clocks, their timing views and diagnostics, and the install guide. */
export function ResultsWorkspace(props: ResultsWorkspaceProps) {
    const { itemLabel } = useGameNames();
    const saved = props.generatedFor?.config ?? null;
    const hasResults = props.alternatives.length > 0 || props.pending.length > 0;
    const selected = props.alternatives[props.selectedIndex];
    const selectClock = (index: number) => {
        const next = props.alternatives[index];
        if (!next || next === selected) return;
        props.onSelect(index);
    };
    const noticeKind = deeperSearchNoticeOf({
        searchesSkipped: props.skippedSearches.length > 0,
        searchedDeeper: props.searchedDeeper,
        keptOn: props.keptOn,
        isRunning: props.isRunning,
        stale: props.staleFor !== null,
    });

    // the list shows while there are clocks, or a run that keeps the notice of Search deeper (and its focus) on the page
    const notes = selected && notesOf(selected);
    const search = noticeKind !== 'none' && <DeeperSearchNotice kind={noticeKind}
        recommendedLabel={props.recommendedIndex === null ? null : props.alternatives[props.recommendedIndex]?.label ?? null}
        canSearchDeeper={props.canSearchDeeper} blockedBy={props.searchDeeperBlockedBy} onSearchDeeper={props.onSearchDeeper} />;
    const diagnosticsAttention = Boolean(props.fuelView || (props.swingBackoffReport?.triggered && props.swingBackoffReport.stable_terminal_swing_count === null));
    const generationStats = generationStatsLine(props.runStats);
    const hasPreviews = (props.findPreviews?.length ?? 0) > 0;
    const listShown = hasResults || generationStats !== null || hasPreviews || noticeKind === 'searching';
    // below md (phones and tablets in portrait) Results is one column that scrolls with the page
    const narrow = useTheme().breakpoints.down('md');
    return (
        // the texts of the shown clocks name the start they were judged from, not the one the form holds now
        <JudgedStartContext.Provider value={judgedStartOf(saved?.overrides)}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - var(--app-header-height, 48px) - var(--footer-height, 0px) - 12px)', minHeight: 0, [narrow]: { height: 'auto' } }}>
            {props.staleFor !== null && hasResults && (
                <StaleResultsBanner generatedFor={props.staleFor} changes={props.changes} onGenerate={props.onGenerate} canGenerate={props.canGenerate} />
            )}

            {props.error && (
                <Alert severity="error" sx={{ mb: 2 }}>
                    {props.error}
                </Alert>
            )}

            {!props.isRunning && hasResults && <RunNotes stoppedEarly={props.stoppedEarly} pickGone={props.pickGone} />}
            {!hasResults && props.generationAssumptions && <Typography variant="body2" data-start-assumption>{startCheckSummary([], props.generationAssumptions)}</Typography>}

            {!hasResults && !hasPreviews && !props.isRunning && !props.error && (
                <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="text.secondary">
                        {props.generationAssumptions ? 'This run made no clocks. Check the build or generate again.' : 'Nothing generated yet. Press Generate to make clocks for your build.'}
                    </Typography>
                </Paper>
            )}

            {hasResults && selected && <Box data-results-columns sx={{ flex: 1, minHeight: 0, [narrow]: { flex: 'none' } }}>
                <TimingResults alternatives={props.alternatives} selectedIndex={props.selectedIndex} onSelect={selectClock} recommendedIndex={props.recommendedIndex}
                    search={search} pending={props.pending} generationStats={generationStats} findPreviews={props.findPreviews} diagnosticsAttention={diagnosticsAttention}
                    details={notes && <>
                        <ModelChecks selected={selected} generation={props.generationAssumptions} swingBackoffReport={props.swingBackoffReport}
                            assumptions={saved && <InserterAssumptions inserters={saved.inserters} detailed />} />
                        <DetailsPanel insights={notes.overview} nothing={notes.diagnostics ? DIAGNOSTICS_COPY.overviewNothing : undefined}
                            fuelView={props.fuelView} shiftOptions={props.shiftOptions} swingBackoffReport={props.swingBackoffReport} inserters={saved?.inserters}
                            madeBy={selected.madeBy}
                            onReviewInserter={props.staleFor === null ? props.onReviewInserter : undefined} />
                    </>}
                    config={saved} running={props.isRunning} onInstall={props.blueprintString ? props.onInstall : undefined} />
            </Box>}
            {listShown && !selected && <Box sx={{ flex: 1, minHeight: 0, maxWidth: 312 }}>
                <ClockRail search={search} pending={props.pending} generationStats={generationStats} findPreviews={props.findPreviews}
                    ranked={partitionClockRows(props.alternatives, { isStable: clock => statusOf(clock).kind === 'stable' })}
                    selectedIndex={-1} compareIndex={null} recommendedIndex={null} onSelect={selectClock}
                    config={saved} styles={new ItemMap()} itemLabel={itemLabel} />
            </Box>}

            {selected && <InstallClockDialog open={props.installOpen} onClose={props.onInstallClose}
                selected={selected} blueprintString={props.blueprintString} staleFor={props.staleFor}
                copyLabel={props.copyLabel} copied={props.copied} onCopy={props.onCopy}
                build={props.installBuild} orbits={props.installOrbits} />}

            {/* Debug logging remains opt-in; timelines are available in the normal workspace. */}
            {props.developerTools && (
                <DeveloperToolsPanel
                    logs={props.logs}
                    streamLogs={props.streamLogs}
                    onStreamLogsChange={props.onStreamLogsChange}
                    onClearLogs={props.onClearLogs}
                />
            )}
        </Box>
        </JudgedStartContext.Provider>
    );
}
