import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { compareItems, ItemSet, RecipeMap, refusalOfPickIn, sameItem } from 'clock-generator/light';
import type { RecipeRef, SetpointOutput } from 'clock-generator/light';
import { isFluidSetpoint } from '@/utils/fluids';
import { minedItemNamesOf } from '@/utils/minedItems';
import { countsOf } from '@/utils/targetCounts';
import { rateLimitStatusOf, rateMaxOf, resultComesBack } from '@/utils/targetRateLimit';
import { buildValidationIssues, isRefused, refusedInserterIdsOf } from '@/utils/buildValidation';
import { barNoteOf, focusBarNote, focusProblemTarget, PROBLEM_TEXT, problemsOf } from '@/utils/firstProblem';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import { afterCheck, decideCheckOnly, decideGenerate, startsRun } from '@/utils/checkThenGenerate';
import type { CheckOutcome, CheckStatus } from '@/utils/checkThenGenerate';
import { isUnknownRecipe } from '@/utils/machinePrototype';
import { configKeyOf } from '@/utils/resultsStaleness';
import { DEEPER_SEARCH_KEPT_ON, withDeeperSearch } from '@/utils/deeperSearch';
import { keptPictureOf } from '@/utils/layoutBuildPicture';
import { nextStepOf } from '@/utils/nextStep';
import { importedAsOneUnitText } from '@/utils/pasteText';
import { itemName, nameIdsInText } from '@/utils/gameNames';
import type { GameNames } from '@/utils/gameNames';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { RowsWait } from '@/utils/configForm/layoutForm';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { applyRepeatedUnitConversion } from '@/utils/configForm/repeatedUnitConversion';
import { askEngine } from '@/worker/engineClient';
import type { CraftingMachineData, LiveCoverage, RecipeLookup, RepeatedUnitsRecovery, ValidatedResponse } from '@/worker/types';
import type { useOutputTransfers } from '@/hooks/useOutputTransfers';
import type { OutputChestIssue } from '@/utils/outputChestIssues';
import type { WorkflowView } from '@/components/WorkflowBar';
import { useMachinesMax } from '@/hooks/useMachineFacts';
import { QUERY_LIMIT_MS } from '@/hooks/useDelayedEngineQuery';
import { useTargetRateMax } from '@/hooks/useTargetRateMax';
import { useNotify } from '@/hooks/useMessages';
import type { BuildMutationSnapshot, useConfigForm } from '@/features/configuration';
import { buildStateOf, layoutWaitOf, SETTLED_LAYOUT_WAIT, usePublishedBuildState } from '@/features/layout-editor';
import type { useUndo } from '@/hooks/useUndo';
import type { UseSimulationWorkerResult, ValidationState } from '../simulationWorkerState';

/** Whether the build is still the one a captured snapshot saw: same opening, revision and form. */
function sameBuild(a: BuildMutationSnapshot, b: BuildMutationSnapshot): boolean {
    return a.build_id === b.build_id && a.revision === b.revision && a.form === b.form;
}

interface UseCheckAndRunArgs {
    config: ConfigFormData;
    engine_config: Config;
    config_key: string;
    /** Why the rows are not those of the build as it is now; null when they are */
    rows_wait: RowsWait | null;
    readRowsAgain: () => void;
    is_initialized: boolean;
    is_running: boolean;
    incoming_loading?: boolean;
    incoming_loading_visible?: boolean;
    isIncomingLoading?: () => boolean;
    run_stream_logs: boolean;
    error: string | null;
    error_recovery: RepeatedUnitsRecovery | null;
    validation: ValidationState;
    check_status: CheckStatus;
    checked_coverage: LiveCoverage | null;
    coverage_query?: { settled: boolean; failed: boolean; late?: boolean; error: unknown };
    coverage_attempt?: number;
    rate_attempt?: number;
    wait_again?: number;
    retryQueries?: (failures: readonly { kind: 'coverage' | 'rate-limit'; late?: boolean }[]) => void;
    checked_plan: ValidatedResponse['validation'] | null;
    chest_issues: OutputChestIssue[];
    output_generation_issues: ReturnType<typeof useOutputTransfers>['generationIssues'];
    game_names: GameNames;
    resource_names: string[];
    item_names: string[];
    getRecipeInfo: RecipeLookup;
    crafting_machines: CraftingMachineData;
    blank_build: boolean;
    built_by_hand: boolean;
    blueprint_string: string | null;
    results_are_stale: boolean;
    view: WorkflowView;
    goToTarget: (target: FocusTarget) => void;
    goToCheckError: () => void;
    showResults: () => void;
    cancelRestore: () => void;
    withdrawUndo: () => void;
    /** At each run or check that a press starts: what was pressed before it and has not opened yet ends */
    onRunStart: () => void;
    isEditing: () => boolean;
    validate: (config: Config) => Promise<CheckOutcome>;
    cancel: () => void;
    runSimulation: UseSimulationWorkerResult['runSimulation'];
    updateOverrides: ReturnType<typeof useConfigForm>['updateOverrides'];
    captureBuildMutation: () => BuildMutationSnapshot;
    commitBuildReplacement: ReturnType<typeof useConfigForm>['commitBuildReplacement'];
    offerUndo: ReturnType<typeof useUndo>['offerUndo'];
    offerUndoOfBuild: (message: string, options?: Parameters<ReturnType<typeof useUndo>['offerUndo']>[1], source_key?: string) => ((suffix?: string) => void) | undefined;
    onBuildReplaced: () => void;
}

/** Check and Generate for the open build: what blocks it, the next step, and the stale-safe repeated-unit conversion. */
export function useCheckAndRun({
    config, engine_config, config_key, rows_wait, readRowsAgain, is_initialized, is_running,
    incoming_loading = false, incoming_loading_visible = incoming_loading, isIncomingLoading,
    run_stream_logs, error, error_recovery, validation, check_status, checked_coverage, coverage_query = { settled: true, failed: false, late: false, error: null }, coverage_attempt = 0, rate_attempt = 0, wait_again = 0, retryQueries, checked_plan,
    chest_issues, output_generation_issues, game_names,
    resource_names, item_names, getRecipeInfo, crafting_machines, blank_build, built_by_hand, blueprint_string,
    results_are_stale, view, goToTarget, goToCheckError, showResults, cancelRestore, withdrawUndo, onRunStart, isEditing,
    validate, cancel, runSimulation, updateOverrides, captureBuildMutation, commitBuildReplacement,
    offerUndo, offerUndoOfBuild, onBuildReplaced,
}: UseCheckAndRunArgs) {
    const notify = useNotify();
    const config_key_ref = useRef(config_key);
    useEffect(() => { config_key_ref.current = config_key; }, [config_key]);
    const mounted_ref = useRef(false);
    // a check whose worker crashed did not judge the build; one that did judge it and refused it
    const check_crashed = validation.status === 'invalid' && validation.crashed === true;
    const refused_validation = validation.status === 'invalid' && check_status === 'invalid' && !validation.crashed ? validation : null;
    // A conversion capability belongs to the complete current input, including generation-only settings.
    // One copy would have rows of its own, which a build saved as its entities cannot take.
    const recoveryForBuild = (recovery?: RepeatedUnitsRecovery | null) => config._layout === undefined && recovery?.sourceConfigKey === config_key ? recovery : undefined;
    // a build of several identical copies, which Check clocks as given: the Build check note, with one copy where it can be offered
    const repeated_copies = validation.status === 'valid' && check_status === 'valid' ? recoveryForBuild(validation.recovery) : undefined;
    const generation_recovery = recoveryForBuild(error_recovery);
    const failure_recovery = recoveryForBuild(refused_validation?.recovery) ?? generation_recovery;
    const conversion_recovery = failure_recovery ?? repeated_copies;
    const repeated_copies_text = useMemo(() => {
        if (repeated_copies === undefined) return null;
        const conversion = repeated_copies.conversion;
        if (conversion.kind === 'available') return `This build holds ${conversion.multiplicity} identical copies.`;
        const text = importedAsOneUnitText({ stage: conversion.stage, reason: { code: conversion.code, message: conversion.message },
            repeatedGroups: repeated_copies.detectedCopies }, engine_config);
        return `${text.what} ${text.next}`;
    }, [repeated_copies, engine_config]);
    // the most the machines making the target recipe can make (or destroy, for a target that counts the item destroyed): a target above it is a problem
    const target_counts = countsOf(config.setpoint);
    const machines_with_return = useMemo(() => config.machines.map(machine => ({ ...machine,
        comes_back: resultComesBack(machine, config.inserters, config.setpoint.item) })), [config.machines, config.inserters, config.setpoint.item]);
    const machines_only_max = useMachinesMax(config.setpoint.item, machines_with_return, target_counts);
    // Identifies the Layout build on screen apart from items_per_second, so an edit beyond the rate drops any older rate limit before layout-read lands.
    const layout_build = config._layout?.build;
    const layout_build_key = useMemo(
        () => layout_build === undefined ? undefined : JSON.stringify({ ...layout_build, setpoint: { ...layout_build.setpoint, items_per_second: 0 } }),
        [layout_build],
    );
    const [read_layout_key, setReadLayoutKey] = useState<string | null>(null);
    if (layout_build_key === undefined) {
        if (read_layout_key !== null) setReadLayoutKey(null);
    } else if (rows_wait === null && read_layout_key !== layout_build_key) {
        setReadLayoutKey(layout_build_key);
    }
    // the engine's own limit, which counts the inserters and belts too, as the check that refuses a target above it does
    const feasible_max = useTargetRateMax(engine_config, is_initialized && rows_wait === null, rate_attempt, config._layout === undefined ? undefined : QUERY_LIMIT_MS, wait_again);
    const layout_unreadable = config._layout !== undefined && config._layout.read !== null
        && (config._layout.read.kind !== 'read' || config._layout.read.status !== 'ready');
    const layout_rows_stale = layout_build_key !== undefined && (
        layout_unreadable
        || rows_wait === 'failed'
        || (rows_wait === 'reading' && read_layout_key !== layout_build_key)
    );
    const effective_feasible = useMemo(
        () => layout_rows_stale ? { max: null, current: false, failed: false } : feasible_max,
        [layout_rows_stale, feasible_max],
    );
    // a machine with an unknown recipe might make the target: the most the others make says nothing of the build then
    const has_unknown_recipe = config.machines.some(machine => isUnknownRecipe(machine.recipe, crafting_machines));
    const machines_max = useMemo(() => has_unknown_recipe ? null : rateMaxOf(machines_only_max, effective_feasible, config.setpoint.items_per_second),
        [has_unknown_recipe, machines_only_max, effective_feasible, config.setpoint.items_per_second]);
    const rate_limit_status = useMemo(
        () => rateLimitStatusOf({
            has_item: Boolean(config.setpoint.item),
            has_unknown_recipe,
            items_per_second: config.setpoint.items_per_second,
            copies: config.setpoint.copies,
            machines_only_max,
            feasible: effective_feasible,
            checking: !layout_unreadable && (rows_wait === 'reading' || (rows_wait === null && (!is_initialized || (!feasible_max.current && !feasible_max.failed)))),
        }),
        [config.setpoint.item, config.setpoint.items_per_second, config.setpoint.copies, has_unknown_recipe, machines_only_max, effective_feasible, layout_unreadable, rows_wait, is_initialized, feasible_max],
    );
    const { destroyedItemNames, eligibleOutputs, configuredOutputs, machineRecipes } = useMemo(() => {
        const inputs = new ItemSet();
        const eligible = new ItemSet();
        const outputs = new RecipeMap<SetpointOutput | null>();
        for (const machine of config.machines) {
            if (!machine.recipe) continue;
            const info = getRecipeInfo(machine.recipe);
            info?.ingredients.forEach(item => inputs.add(item));
            const output = info?.output ?? null;
            const previous = outputs.get(machine.recipe);
            if (previous?.kind !== 'output') outputs.set(machine.recipe, output);
            if (output?.kind !== 'output') continue;

            // A setpoint can count the machine's primary result or its supported fluid choice.
            eligible.add(output.item);
            if (output.fluid_choice !== undefined) eligible.add(output.fluid_choice);
            if (previous?.kind === 'output' && !sameItem(previous.item, output.item)) {
                outputs.set(machine.recipe, {
                    ...previous,
                    choices: [...new ItemSet([...previous.choices, previous.item, ...output.choices, output.item])],
                });
            }
        }
        return {
            destroyedItemNames: [...inputs].sort(compareItems), eligibleOutputs: [...eligible],
            configuredOutputs: outputs, machineRecipes: [...outputs.keys()],
        };
    }, [config.machines, getRecipeInfo]);
    const recipeOutputOf = useCallback((recipe: RecipeRef) => configuredOutputs.get(recipe) ?? null, [configuredOutputs]);
    // The unit belongs to the product, even before a machine making it has been added.
    const fluid_setpoint = isFluidSetpoint(config.setpoint);
    // a setpoint item the machines make, but not as the output the engine counts, is refused with the one it counts
    const setpoint_reason = target_counts === 'made' && config.setpoint.item !== null ? refusalOfPickIn(config.setpoint.item, machineRecipes, recipeOutputOf) : null;
    // what a drill can mine: the resources that are items
    const mined_item_names = useMemo(() => minedItemNamesOf(resource_names, item_names), [resource_names, item_names]);
    // what keeps the build from being clocked, and so where Generate goes instead
    const validation_issues = useMemo(() => buildValidationIssues({
        field_problems: problemsOf({
            setpoint: config.setpoint,
            machines: config.machines,
            machines_max,
            fluid: fluid_setpoint,
            isUnknownRecipe: recipe => isUnknownRecipe(recipe, crafting_machines),
        }).concat(output_generation_issues.map(issue => ({ text: issue.message,
                    target: { kind: 'machine-result-target', machine_id: issue.machine_id } as FocusTarget }))),
        coverage: checked_coverage?.issues ?? [], scope_refusal: checked_coverage?.refusal, scope_refusal_inserters: checked_coverage?.refusal_inserters, pickups_not_tested: checked_coverage?.pickupsNotTested,
        lane_shared_by_copies: checked_coverage?.laneSharedByCopies, lane_shared_by_copies_inserters: checked_coverage?.laneSharedByCopiesInserters,
        side_overfilled: checked_coverage?.sideOverfilled, side_loaded_drops: checked_coverage?.sideLoadedDrops,
        output_line_fallbacks: checked_coverage?.outputLineFallbacks,
        splitter_route_note: checked_plan?.splitter_route_note,
        ground_inserters: config._ground_inserters,
        lanes_exactly_full: checked_coverage?.lanesExactlyFull, lanes_exactly_full_inserters: checked_coverage?.lanesExactlyFullInserters, copy_gap_needed: checked_coverage?.copyGapNeeded,
        machine_prototypes: checked_coverage?.machinePrototypes?.map(issue => ({ ...issue, message: nameIdsInText(game_names, issue.message) })), repeated_copies: repeated_copies_text, chests: config.chests, inserters: config.inserters, machines: config.machines, belts: config.belts, drills: config.drills?.configs, getRecipeInfo, crafting_machines, chest_issues,
        names: game_names,
        coverageText: issue => (issue.kind === 'missing_input_inserter' ? PROBLEM_TEXT.missingInput : PROBLEM_TEXT.missingOutput)(
            issue.machine_id, issue.item_name, id => itemName(game_names, id)),
        failure: refused_validation
            ? { message: refused_validation.message, diagnostics: refused_validation.diagnostics }
            : error && generation_recovery ? { message: error } : undefined,
    }).map(issue => ({
        ...issue,
        text: issue.verbatim ? issue.text : nameIdsInText(game_names, issue.text),
        lead: issue.lead === undefined ? undefined : nameIdsInText(game_names, issue.lead),
    })), [config.setpoint, config.machines, config.chests, config.inserters, config.belts, config.drills, config._ground_inserters, checked_coverage, checked_plan, chest_issues, machines_max, fluid_setpoint, game_names, refused_validation, error, generation_recovery, output_generation_issues, repeated_copies_text, getRecipeInfo, crafting_machines]);
    const problems = useMemo(() => validation_issues.filter(issue => issue.blocks_generation), [validation_issues]);
    const layout_wait = useMemo(
        () => config._layout === undefined ? SETTLED_LAYOUT_WAIT : layoutWaitOf({
            initialized: is_initialized,
            rows_wait,
            coverage: coverage_query,
            needs_rate_limit: Boolean(engine_config.setpoint.item),
            rate_limit: feasible_max,
            repeated: coverage_attempt > 0 || rate_attempt > 0 || wait_again > 0,
        }),
        [config._layout, is_initialized, rows_wait, coverage_query, engine_config.setpoint.item, feasible_max, coverage_attempt, rate_attempt, wait_again],
    );
    const published_layout_state = usePublishedBuildState(config._layout?.build, config.setpoint, validation_issues);
    const layout_state = useMemo(
        () => config._layout === undefined ? null : (published_layout_state ?? buildStateOf(config._layout, config.setpoint, validation_issues, {
            itemLabel: item => itemName(game_names, item),
            names: game_names,
            reading: config._layout.read === null || layout_wait.pending,
            query_failures: layout_wait.failures,
            target_refusal: checked_coverage?.targetRefusal,
        })),
        [config._layout, published_layout_state, config.setpoint, validation_issues, game_names, layout_wait, checked_coverage?.targetRefusal],
    );
    const active_problems = useMemo(
        () => layout_state === null ? problems : layout_state.kind === 'problems' ? [...layout_state.problems] : [],
        [layout_state, problems],
    );
    const is_empty_layout = config._layout !== undefined && config._layout.build.entities.length === 0;
    const invalid_rate = !is_empty_layout && problems.some(problem => problem.field_target?.kind === 'target-rate');
    // the inserters the engine's refusal names, live or from the last check: their rows are outlined while it stands
    const refused_inserter_ids = useMemo(() => refusedInserterIdsOf(problems), [problems]);
    // the engine's refusal is for the build as the last check saw it: any change to the build takes it away
    const refused = isRefused(problems);
    // In the Layout view, Generate and Check only follow the single build state; one exception: a failed read or live query keeps Generate on to try again.
    const layout_query_failed = layout_state !== null && layout_wait.failures.length > 0;
    const layout_read_failed = layout_state !== null && (rows_wait === 'failed' || layout_query_failed);
    const layout_blocked_reason: 'empty' | 'reading' | 'problems' | null =
        layout_state === null || layout_read_failed || layout_state.kind === 'ready'
            ? null
            : layout_state.kind;

    // set while a check Generate started runs, which goes on to generate
    const [checking_for, setCheckingFor] = useState<'generate' | null>(null);
    const [conversion_pending, setConversionPending] = useState(false);
    const conversion_token_ref = useRef(0);
    const conversion_pending_ref = useRef(false);
    const conversion_recheck_ref = useRef<{
        token: number; owner: BuildMutationSnapshot; key: string; complete?: (suffix?: string) => void;
    } | null>(null);
    useEffect(() => {
        mounted_ref.current = true;
        const token = conversion_token_ref;
        return () => { mounted_ref.current = false; token.current++; };
    }, []);
    const setPendingConversion = useCallback((pending: boolean) => {
        conversion_pending_ref.current = pending;
        setConversionPending(pending);
    }, []);
    const isConversionCurrent = useCallback((token: number, owner?: BuildMutationSnapshot) =>
        mounted_ref.current && token === conversion_token_ref.current && (!owner || sameBuild(captureBuildMutation(), owner)), [captureBuildMutation]);
    const retireConversion = useCallback(() => {
        conversion_token_ref.current++;
        conversion_recheck_ref.current = null;
        setPendingConversion(false);
    }, [setPendingConversion]);
    const generating = is_running || checking_for !== null;
    // both buttons are off while a check, generation, or incoming build load runs
    // and while the rows or coverage are not those of the build; after a failed read Generate stays on to read again
    const busy_without_incoming = generating || validation.status === 'running' || conversion_pending || rows_wait === 'reading' || rows_wait === 'incomplete'
        || (layout_state !== null && layout_state.kind === 'reading');
    const busy = busy_without_incoming || incoming_loading;
    // a running check that Generate did not start shows on Check only
    const checking: 'generate' | 'check-only' | null = conversion_pending ? 'generate' : validation.status === 'running' ? (checking_for ?? 'check-only') : null;
    const note = blank_build ? barNoteOf({ problems: active_problems, busy: busy_without_incoming || incoming_loading_visible, check_status, blank: true, entry_route: built_by_hand ? 'manual' : 'routes' }) : null;
    // the one filled button of the bar and the card: Generate, or the Copy of the clocks it made
    const primary_action = nextStepOf({
        problem_count: active_problems.length,
        // a generation, with the check Generate starts first; Check only alone leaves fresh clocks the next step
        is_running: generating,
        has_blueprint: blueprint_string !== null,
        stale: results_are_stale,
        view,
        // Copy stays in the sticky toolbar on both Configure and Results.
        page_has_copy: false,
    });
    // who started the running or last check, for the announcements: Generate leads on by itself
    const [checked_for_generate, setCheckedForGenerate] = useState(false);

    const preflight = useCallback(<D extends Parameters<typeof startsRun>[0]>(decide: (input: Parameters<typeof decideGenerate>[0]) => D, issues: Problem[]) => {
        if (incoming_loading || isIncomingLoading?.()) {
            return { kind: 'wait' } as D;
        }
        cancelRestore();
        // read at the press: a conversion starting in the same frame has not rendered yet
        if (rows_wait === 'failed') readRowsAgain();
        if (layout_query_failed) {
            retryQueries?.(layout_wait.failures);
            return { kind: 'wait' } as D;
        }
        const decision = decide({ initialized: is_initialized && rows_wait === null, generating: generating || conversion_pending_ref.current, check_status, problems: issues, last_check_crashed: check_crashed });
        // running the build accepts it: an Undo offered before this press ends here, once (not when the check's own generation starts later)
        if (startsRun(decision)) {
            withdrawUndo();
            onRunStart();
        }
        return decision;
    }, [incoming_loading, isIncomingLoading, cancelRestore, is_initialized, rows_wait, readRowsAgain, layout_query_failed, layout_wait.failures, retryQueries, generating, check_status, check_crashed, withdrawUndo, onRunStart]);

    /**
     * What Generate and Search deeper share: go to the first problem, or to the reason the last check failed; or check
     * the build first; then `start` the generation for the build as it was checked
     */
    const runChecked = useCallback((start: (config: Config) => void) => {
        const config = engine_config;
        // a crashed check: Generate checks again instead of going to its error
        const decision = preflight(decideGenerate, active_problems);
        switch (decision.kind) {
            case 'wait':
                return;
            case 'go-to-problem':
                if (decision.problem.target) goToTarget(decision.problem.target);
                return;
            case 'go-to-check-error':
                goToCheckError();
                return;
            case 'generate':
                start(config);
                return;
            case 'check-first':
                setCheckingFor('generate');
                setCheckedForGenerate(true);
                validate(config).then((outcome) => {
                    setCheckingFor(null);
                    const next = afterCheck(outcome);
                    if (next === 'generate' && configKeyOf(config) === config_key_ref.current) {
                        start(config);
                    } else if (next === 'go-to-check-error') {
                        goToCheckError();
                    }
                });
                return;
        }
    }, [preflight, engine_config, active_problems, goToTarget, goToCheckError, validate]);

    // stops the generation, or the check Generate started (whose Generate then does not start)
    const handleCancel = useCallback(() => {
        retireConversion();
        cancel();
        setCheckingFor(null);
    }, [cancel, retireConversion]);

    // checks without moving the page: the result shows as the chip, the alert and the transfer plan
    const handleCheckOnly = useCallback(() => {
        const live_problems = active_problems.filter(issue => issue.source !== 'engine');
        const decision = preflight(decideCheckOnly, live_problems);
        if (decision.kind === 'show-problems') {
            if (blank_build) focusBarNote();
            else if (live_problems[0]?.target) goToTarget(live_problems[0].target);
        } else if (decision.kind === 'check') {
            setCheckedForGenerate(false);
            validate(engine_config);
        }
    }, [preflight, active_problems, validate, engine_config, blank_build, goToTarget]);

    // After a committed conversion renders, check the converted build once, while it is still the one converted.
    useEffect(() => {
        const conversion = conversion_recheck_ref.current;
        if (!conversion) return;
        conversion_recheck_ref.current = null;
        const current = captureBuildMutation();
        if (!isConversionCurrent(conversion.token) || !sameBuild(current, conversion.owner)
            || configKeyOf(engine_config) !== conversion.key) return;
        setCheckedForGenerate(true); // The conversion gives the one announcement itself, when its check ends below.
        // The accepted action has disappeared; move focus only while this committed owner is current.
        cancelRestore();
        focusProblemTarget({ kind: 'target-rate' });
        // Internal Check intentionally retains whole-build Undo; it never starts Generate.
        void validate(formDataToConfig(current.form)).then(outcome => {
            if (outcome.kind === 'dropped' || !isConversionCurrent(conversion.token, current)) return;
            conversion.complete?.(outcome.kind === 'valid' ? 'Check passed.' : 'The check failed. Review the reason in Configure.');
            if (outcome.kind === 'invalid') goToCheckError();
        });
    }, [cancelRestore, engine_config, validate, captureBuildMutation, isConversionCurrent, goToCheckError]);

    // a checked run: progress and the clocks arrive on Results, with the picture of a build on its layout as it is now
    const open_layout = config._layout;
    const runToResults = useCallback((config: Config, search_deeper?: boolean) => {
        runSimulation(config, run_stream_logs, search_deeper, open_layout === undefined ? null : keptPictureOf(open_layout));
        showResults();
    }, [runSimulation, run_stream_logs, open_layout, showResults]);
    const handleGenerate = useCallback(() => runChecked(config => runToResults(config)), [runChecked, runToResults]);

    // only a build that cannot be clocked as it is has the conversion as its next step: one of copies is clocked as given
    const conversion_is_next_step = view === 'configure' && !busy && failure_recovery?.conversion.kind === 'available' && !check_crashed;
    const handleConvertRepeatedUnit = useCallback(async () => {
        if (!is_initialized || busy || conversion_pending_ref.current || conversion_recovery?.conversion.kind !== 'available'
            || isEditing()) return;
        const snapshot = captureBuildMutation();
        const captured_config = formDataToConfig(snapshot.form), old_key = configKeyOf(captured_config);
        if (old_key !== conversion_recovery.sourceConfigKey) return;
        const token = ++conversion_token_ref.current;
        setPendingConversion(true);
        try {
            const checked = await askEngine({ kind: 'repeated-unit-conversion', config: captured_config });
            if (!isConversionCurrent(token, snapshot) || isEditing()) return;
            if (checked.kind === 'unavailable') {
                notify({ severity: 'warning', text: checked.stage === 'check'
                    ? `One complete copy was identified, but its check failed: ${checked.reason.message} Your build has not changed.`
                    : `${checked.reason.message} Your build has not changed. Select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
                return;
            }
            if (checked.plan.sourceConfigKey !== old_key) throw new Error('The conversion answer does not match this build.');
            const next = applyRepeatedUnitConversion(snapshot.form, checked.plan);
            if (!next) throw new Error('The conversion answer could not be applied completely.');
            let complete: ((suffix?: string) => void) | undefined;
            const committed = commitBuildReplacement(snapshot, next, () => {
                complete = offerUndoOfBuild(`Using one complete modeled copy with ${checked.plan.copies} copies. Items per Second is still the total.`,
                    { defer_announcement: true, snapshot: snapshot.form }, old_key);
            });
            if (!committed) return;
            onBuildReplaced();
            conversion_recheck_ref.current = { token: conversion_token_ref.current, owner: captureBuildMutation(), key: configKeyOf(formDataToConfig(next)), complete };
        } catch (failure) {
            if (isConversionCurrent(token, snapshot)) {
                notify({ severity: 'error', text: `Could not check the conversion: ${failure instanceof Error ? failure.message : 'The engine did not answer.'} Your build has not changed. Try again, or select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
            }
        } finally {
            if (isConversionCurrent(token)) setPendingConversion(false);
        }
    }, [is_initialized, busy, isEditing, conversion_recovery, captureBuildMutation, commitBuildReplacement, offerUndoOfBuild, onBuildReplaced, notify, isConversionCurrent, setPendingConversion]);
    // Generate with the slower searches, checked first as Generate is: for this run only, or, kept on, by turning the
    // switch on in the form (one the check does not read, so it stays current)
    const handleSearchDeeper = useCallback((keep_on: boolean) => runChecked((config) => {
        if (!keep_on) {
            runToResults(config, true);
            return;
        }
        // the general Undo of an edit would put the results of this run out of date
        offerUndo(form => form.overrides?.search_for_fewer_wake_ups === true ? null : DEEPER_SEARCH_KEPT_ON, { without_undo: true });
        // the form's key once the switch is on, so the results are not taken for out of date
        updateOverrides('search_for_fewer_wake_ups', true);
        runToResults(withDeeperSearch(config));
    }), [runChecked, offerUndo, updateOverrides, runToResults]);
    return {
        target_counts, machines_max, rate_limit_status, destroyedItemNames, eligibleOutputs, fluid_setpoint,
        setpoint_reason, mined_item_names, validation_issues, problems: active_problems, invalid_rate,
        refused_inserter_ids, refused, layout_wait, layout_blocked_reason, layout_read_failed, checking_for, conversion_pending, retireConversion,
        busy, checking, note, primary_action, checked_for_generate,
        handleCancel, handleCheckOnly, handleGenerate, handleSearchDeeper,
        generation_recovery, conversion_recovery, conversion_is_next_step, handleConvertRepeatedUnit,
    };
}
