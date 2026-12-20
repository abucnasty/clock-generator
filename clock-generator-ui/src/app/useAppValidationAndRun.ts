import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import type { Config } from 'clock-generator/browser';
import { compareItems, ItemSet, RecipeMap, refusalOfPickIn, sameItem } from 'clock-generator/light';
import type { ItemRef, RecipeRef, SetpointOutput } from 'clock-generator/light';
import { FLUIDS } from '@/utils/fluids';
import { minedItemNamesOf } from '@/utils/minedItems';
import { countsOf } from '@/utils/targetCounts';
import { rateMaxOf, resultComesBack } from '@/utils/targetRateLimit';
import { buildValidationIssues, isRefused, navigateToOutputRouteRepair, refusedInserterIdsOf } from '@/utils/buildValidation';
import { barNoteOf, focusBarNote, focusProblemTarget, needsListView, PROBLEM_TEXT, problemsOf } from '@/utils/firstProblem';
import type { FocusTarget, Problem } from '@/utils/firstProblem';
import { afterCheck, decideCheckOnly, decideGenerate, startsRun } from '@/utils/checkThenGenerate';
import type { CheckOutcome, CheckStatus } from '@/utils/checkThenGenerate';
import { configKeyOf } from '@/utils/resultsStaleness';
import { withDeeperSearch } from '@/utils/deeperSearch';
import { nextStepOf } from '@/utils/nextStep';
import { itemName, nameIdsInText } from '@/utils/gameNames';
import type { GameNames } from '@/utils/gameNames';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { applyRepeatedUnitConversion } from '@/utils/configForm/repeatedUnitConversion';
import { askEngine } from '@/worker/engineClient';
import type { LiveCoverage, RecipeLookup, RepeatedUnitsRecovery, ValidatedResponse } from '@/worker/types';
import type { useOutputTransfers } from '@/hooks/useOutputTransfers';
import type { OutputChestIssue } from '@/utils/outputChestIssues';
import type { BuildSection } from '@/components/BuildPanel';
import type { WorkflowView } from '@/components/WorkflowBar';
import { useMachinesMax } from '@/hooks/useMachineFacts';
import { useTargetRateMax } from '@/hooks/useTargetRateMax';
import { useNotify } from '@/hooks/useMessages';
import type { BuildMutationSnapshot, useConfigForm } from '@/hooks/useConfigForm';
import type { ValidationState } from '@/features/generation';
import type { useUndo } from '@/hooks/useUndo';

interface UseAppValidationAndRunArgs {
    config: ConfigFormData;
    engine_config: Config;
    config_key: string;
    config_key_ref: MutableRefObject<string>;
    mounted_ref: MutableRefObject<boolean>;
    is_initialized: boolean;
    is_running: boolean;
    run_stream_logs: boolean;
    error: string | null;
    error_recovery: RepeatedUnitsRecovery | null;
    validation: ValidationState;
    check_status: CheckStatus;
    checked_coverage: LiveCoverage | null;
    checked_plan: ValidatedResponse['validation'] | null;
    chest_issues: OutputChestIssue[];
    output_generation_issues: ReturnType<typeof useOutputTransfers>['generationIssues'];
    repeated_copies: RepeatedUnitsRecovery | undefined;
    repeated_copies_text: string | null;
    game_names: GameNames;
    resource_names: string[];
    item_names: string[];
    getRecipeInfo: RecipeLookup;
    blank_build: boolean;
    built_by_hand: boolean;
    blueprint_string: string | null;
    results_are_stale: boolean;
    view: WorkflowView;
    diagram_fullscreen: boolean;
    pending_diagram_target: MutableRefObject<FocusTarget | null>;
    setDiagramFullscreen: Dispatch<SetStateAction<boolean>>;
    setInserterFocusRequest: Dispatch<SetStateAction<{ id: number; filters: boolean; pickup?: boolean } | null>>;
    chooseSection: (next: BuildSection) => void;
    selectSection: (next: BuildSection) => void;
    setView: (view: WorkflowView) => void;
    cancelRestore: () => void;
    withdrawUndo: () => void;
    validate: (config: Config) => Promise<CheckOutcome>;
    cancel: () => void;
    runSimulation: (config: Config, stream_logs: boolean, search_deeper?: boolean) => void;
    updateOverrides: ReturnType<typeof useConfigForm>['updateOverrides'];
    captureBuildMutation: () => BuildMutationSnapshot;
    commitBuildReplacement: ReturnType<typeof useConfigForm>['commitBuildReplacement'];
    offerUndoOfBuild: (message: string, options?: Parameters<ReturnType<typeof useUndo>['offerUndo']>[1], source_key?: string) => ((suffix?: string) => void) | undefined;
    handle_build_replaced_ref: MutableRefObject<() => void>;
}

export function useAppValidationAndRun({
    config, engine_config, config_key, config_key_ref, mounted_ref, is_initialized, is_running,
    run_stream_logs, error, error_recovery, validation, check_status, checked_coverage, checked_plan,
    chest_issues, output_generation_issues, repeated_copies, repeated_copies_text, game_names,
    resource_names, item_names, getRecipeInfo, blank_build, built_by_hand, blueprint_string,
    results_are_stale, view, diagram_fullscreen, pending_diagram_target, setDiagramFullscreen,
    setInserterFocusRequest, chooseSection, selectSection, setView, cancelRestore, withdrawUndo,
    validate, cancel, runSimulation, updateOverrides, captureBuildMutation, commitBuildReplacement,
    offerUndoOfBuild, handle_build_replaced_ref,
}: UseAppValidationAndRunArgs) {
    const notify = useNotify();
    const handleBuildReplaced = useCallback(() => handle_build_replaced_ref.current(), [handle_build_replaced_ref]);
    // the most the machines making the target recipe can make (or destroy, for a target that counts the item destroyed): a target above it is a problem
    const target_counts = countsOf(config.setpoint);
    const machines_with_return = useMemo(() => config.machines.map(machine => ({ ...machine,
        comes_back: resultComesBack(machine, config.inserters, config.setpoint.item) })), [config.machines, config.inserters, config.setpoint.item]);
    const machines_only_max = useMachinesMax(config.setpoint.item, machines_with_return, target_counts);
    // the engine's own limit, which counts the inserters and belts too, as the check that refuses a target above it does
    const feasible_max = useTargetRateMax(engine_config, is_initialized);
    const machines_max = useMemo(() => rateMaxOf(machines_only_max, feasible_max, config.setpoint.items_per_second), [machines_only_max, feasible_max, config.setpoint.items_per_second]);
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
    const fluid_setpoint = target_counts === 'made' && config.setpoint.item !== null && FLUIDS.has(config.setpoint.item.name);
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
        }).concat(output_generation_issues.map(issue => ({ text: issue.message,
                    target: { kind: 'machine-result-target', machine_id: issue.machine_id } as FocusTarget }))),
        coverage: checked_coverage?.issues ?? [], scope_refusal: checked_coverage?.refusal, scope_refusal_inserters: checked_coverage?.refusal_inserters, pickups_not_tested: checked_coverage?.pickupsNotTested,
        lane_shared_by_copies: checked_coverage?.laneSharedByCopies, lane_shared_by_copies_inserters: checked_coverage?.laneSharedByCopiesInserters, side_loaded_drops: checked_coverage?.sideLoadedDrops,
        output_line_fallbacks: checked_coverage?.outputLineFallbacks,
        splitter_route_note: checked_plan?.splitter_route_note,
        ground_inserters: config._ground_inserters,
        lanes_exactly_full: checked_coverage?.lanesExactlyFull, lanes_exactly_full_inserters: checked_coverage?.lanesExactlyFullInserters, copy_gap_needed: checked_coverage?.copyGapNeeded,
        machine_prototypes: checked_coverage?.machinePrototypes?.map(issue => ({ ...issue, message: nameIdsInText(game_names, issue.message) })), repeated_copies: repeated_copies_text, chests: config.chests, inserters: config.inserters, machines: config.machines, belts: config.belts, chest_issues,
        names: game_names,
        coverageText: issue => (issue.kind === 'missing_input_inserter' ? PROBLEM_TEXT.missingInput : PROBLEM_TEXT.missingOutput)(
            issue.machine_id, issue.item_name, id => itemName(game_names, id)),
        failure: validation.status === 'invalid' && check_status === 'invalid' && !validation.crashed
            ? { message: validation.message, diagnostics: validation.diagnostics }
            : error && error_recovery?.sourceConfigKey === config_key ? { message: error } : undefined,
    }).map(issue => ({
        ...issue,
        text: nameIdsInText(game_names, issue.text),
        lead: issue.lead === undefined ? undefined : nameIdsInText(game_names, issue.lead),
    })), [config.setpoint, config.machines, config.chests, config.inserters, config.belts, config._ground_inserters, checked_coverage, checked_plan, chest_issues, machines_max, fluid_setpoint, game_names, validation, check_status, error, error_recovery, config_key, output_generation_issues, repeated_copies_text]);
    const problems = useMemo(() => validation_issues.filter(issue => issue.blocks_generation), [validation_issues]);
    const invalid_rate = problems.some(problem => problem.field_target?.kind === 'target-rate');
    // the inserters the engine's refusal names, live or from the last check: their rows are outlined while it stands
    const refused_inserter_ids = useMemo(() => refusedInserterIdsOf(problems), [problems]);
    // the engine's refusal is for the build as the last check saw it: any change to the build takes it away
    const refused = isRefused(problems);

    // set while a check Generate started runs, which goes on to generate
    const [checking_for, setCheckingFor] = useState<'generate' | null>(null);
    const [conversion_pending, setConversionPending] = useState(false);
    const conversion_token_ref = useRef(0);
    const conversion_pending_ref = useRef(false);
    const conversion_recheck_ref = useRef<{
        token: number; owner: BuildMutationSnapshot; key: string; complete?: (suffix?: string) => void;
    } | null>(null);
    const retireConversion = useCallback(() => {
        conversion_token_ref.current++;
        conversion_pending_ref.current = false;
        conversion_recheck_ref.current = null;
        setConversionPending(false);
    }, []);
    useEffect(() => () => { conversion_token_ref.current++; }, []);
    // both buttons are off while a check or a generation runs
    const busy = is_running || validation.status === 'running' || checking_for !== null || conversion_pending;
    // a running check that Generate did not start shows on Check only
    const checking: 'generate' | 'check-only' | null = conversion_pending ? 'generate' : validation.status === 'running' ? (checking_for ?? 'check-only') : null;
    const note = blank_build ? barNoteOf({ problems, busy, check_status, blank: true, entry_route: built_by_hand ? 'manual' : 'routes' }) : null;
    // the one filled button of the bar and the card: Generate, or the Copy of the clocks it made
    const primary_action = nextStepOf({
        problem_count: problems.length,
        // a generation, with the check Generate starts first; Check only alone leaves fresh clocks the next step
        is_running: is_running || checking_for !== null,
        has_blueprint: blueprint_string !== null,
        stale: results_are_stale,
        view,
        // Copy stays in the sticky toolbar on both Configure and Results.
        page_has_copy: false,
    });
    // who started the running or last check, for the announcements: Generate leads on by itself
    const [checked_for_generate, setCheckedForGenerate] = useState(false);

    // to where the problem is fixed: the Configure view, the List for the machines' fields, and the field itself
    const focusTargetOnPage = useCallback((target: FocusTarget) => {
        // shown before the focus moves: a hidden element takes no focus
        flushSync(() => {
            if (needsListView(target)) chooseSection('all');
            else selectSection('all');
            setView('configure');
        });
        focusProblemTarget(target);
    }, [chooseSection, selectSection, setView]);
    const goToTarget = useCallback((target: FocusTarget) => {
        cancelRestore();
        // The entity editor may have exited, while its enclosing fullscreen dialog
        // still owns focus. Wait for that modal to release the page as well.
        if (diagram_fullscreen) {
            pending_diagram_target.current = target;
            setDiagramFullscreen(false);
            return;
        }
        focusTargetOnPage(target);
    }, [cancelRestore, diagram_fullscreen, focusTargetOnPage, pending_diagram_target, setDiagramFullscreen]);
    const fixOutputRoute = useCallback((machine_id: number, item: ItemRef) => {
        if (!checked_coverage?.refusal) {
            // The panel's output facts may settle before coverage. Resolve the
            // requested item against diagnostics already rendered on the page.
            if (navigateToOutputRouteRepair({ kind: 'missing_output_inserter', machine_id, item_name: item },
                validation_issues, chest_issues, config.inserters, setDiagramFullscreen, goToTarget)) return;
        }
        const connected = config.inserters.find(inserter => inserter.source.type === 'machine' && inserter.source.id === machine_id);
        if (connected) {
            cancelRestore();
            setDiagramFullscreen(false);
            chooseSection('all');
            setView('configure');
            setInserterFocusRequest({ id: connected.id, filters: false });
            return;
        }
        goToTarget({ kind: 'add-inserter' });
    }, [checked_coverage, validation_issues, chest_issues, config.inserters, cancelRestore, chooseSection, setDiagramFullscreen, setInserterFocusRequest, setView, goToTarget]);
    const editOutputInserter = useCallback((id: number) => {
        cancelRestore();
        setDiagramFullscreen(false);
        chooseSection('all');
        setView('configure');
        setInserterFocusRequest({ id, filters: false });
    }, [cancelRestore, chooseSection, setDiagramFullscreen, setInserterFocusRequest, setView]);
    const handleGoToProblem = useCallback((problem: Problem) => {
        if (problem.target) {
            goToTarget(problem.target);
        }
    }, [goToTarget]);

    // after a check, its alert is focused once it is on the page; a new object each time, so the same target again
    // still moves the focus
    const [focus_request, setFocusRequest] = useState<{ target: FocusTarget } | null>(null);
    useEffect(() => {
        if (focus_request) {
            if (!focusProblemTarget(focus_request.target) && focus_request.target.kind === 'validation-panel')
                focusProblemTarget({ kind: 'validation-error' });
        }
    }, [focus_request]);
    const goToCheckError = useCallback(() => {
        cancelRestore();
        setView('configure');
        setFocusRequest({ target: { kind: 'validation-panel' } });
    }, [cancelRestore, setView]);

    /**
     * What Generate and Search deeper share: go to the first problem, or to the reason the last check failed; or check
     * the build first; then `start` the generation for the build as it was checked
     */
    const runChecked = useCallback((start: (config: Config) => void) => {
        cancelRestore();
        const config = engine_config;
        // a check whose worker crashed did not judge the build: Generate checks again instead of going to its error
        const last_check_crashed = validation.status === 'invalid' && validation.crashed === true;
        const decision = decideGenerate({ initialized: is_initialized, generating: is_running || checking_for !== null || conversion_pending_ref.current, check_status, problems, last_check_crashed });
        // running the build accepts it: an Undo offered before this press ends here, once (not when the check's own
        // generation starts later)
        if (startsRun(decision)) withdrawUndo();
        switch (decision.kind) {
            case 'wait':
                return;
            case 'go-to-problem':
                if (decision.problem.target) {
                    goToTarget(decision.problem.target);
                }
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
    }, [cancelRestore, engine_config, config_key_ref, is_initialized, is_running, checking_for, check_status, validation, problems, withdrawUndo, goToTarget, goToCheckError, validate, setCheckingFor]);

    // stops the generation, or the check Generate started (whose Generate then does not start)
    const handleCancel = useCallback(() => {
        retireConversion();
        cancel();
        setCheckingFor(null);
    }, [cancel, setCheckingFor, retireConversion]);

    // checks without moving the page: the result shows as the chip, the alert and the swing plan
    const handleCheckOnly = useCallback(() => {
        cancelRestore();
        const live_problems = problems.filter(issue => issue.source !== 'engine');
        const decision = decideCheckOnly({ initialized: is_initialized, generating: is_running || checking_for !== null || conversion_pending_ref.current, check_status, problems: live_problems });
        if (startsRun(decision)) withdrawUndo();
        if (decision.kind === 'show-problems') {
            if (blank_build) focusBarNote();
            else if (live_problems[0]?.target) goToTarget(live_problems[0].target);
        } else if (decision.kind === 'check') {
            setCheckedForGenerate(false);
            validate(engine_config);
        }
    }, [cancelRestore, is_initialized, is_running, checking_for, check_status, problems, withdrawUndo, validate, engine_config, blank_build, goToTarget]);

    // excluding an ingredient from the LCM is done inside the validated plan, so it refreshes that plan itself
    const revalidate_on_change_ref = useRef(false);
    useEffect(() => {
        const conversion = conversion_recheck_ref.current;
        if (conversion) {
            conversion_recheck_ref.current = null;
            const current = captureBuildMutation();
            if (conversion.token !== conversion_token_ref.current || current.build_id !== conversion.owner.build_id
                || current.revision !== conversion.owner.revision || current.form !== conversion.owner.form
                || configKeyOf(engine_config) !== conversion.key) return;
            setCheckedForGenerate(true); // D10 owns the single deferred announcement and focus.
            // The accepted action has disappeared; move focus only while this committed owner is current.
            cancelRestore();
            focusProblemTarget({ kind: 'target-rate' });
            // Internal Check intentionally retains whole-build Undo; it never starts Generate.
            void validate(formDataToConfig(current.form)).then(outcome => {
                const owner = captureBuildMutation();
                if (!mounted_ref.current || conversion.token !== conversion_token_ref.current || outcome.kind === 'dropped'
                    || owner.build_id !== current.build_id || owner.revision !== current.revision || owner.form !== current.form) return;
                conversion.complete?.(outcome.kind === 'valid' ? 'Check passed.' : 'The check failed. Review the reason in Configure.');
                if (outcome.kind === 'invalid') goToCheckError();
            });
            return;
        }
        if (revalidate_on_change_ref.current) {
            revalidate_on_change_ref.current = false;
            validate(engine_config);
        }
    }, [cancelRestore, engine_config, mounted_ref, validate, captureBuildMutation, goToCheckError]);

    const handleGenerate = useCallback(() => runChecked((config) => {
        runSimulation(config, run_stream_logs);
        // progress and the clocks arrive there
        setView('results');
    }), [runChecked, runSimulation, run_stream_logs, setView]);

    // A conversion capability belongs to the complete current input, including generation-only settings.
    const check_recovery = validation.status === 'invalid' && check_status === 'invalid' && !validation.crashed
        && validation.recovery?.sourceConfigKey === config_key ? validation.recovery : undefined;
    const generation_recovery = error_recovery?.sourceConfigKey === config_key ? error_recovery : undefined;
    const conversion_recovery = check_recovery ?? generation_recovery ?? repeated_copies;
    // only a build that cannot be clocked as it is has the conversion as its next step: one of copies is clocked as given
    const conversion_is_next_step = view === 'configure' && !busy && (check_recovery ?? generation_recovery)?.conversion.kind === 'available'
        && !(validation.status === 'invalid' && validation.crashed === true);
    const handleConvertRepeatedUnit = useCallback(async () => {
        if (!is_initialized || busy || conversion_pending_ref.current || conversion_recovery?.conversion.kind !== 'available'
            || document.querySelector('[data-edits-build]')) return;
        const snapshot = captureBuildMutation();
        const captured_config = formDataToConfig(snapshot.form), old_key = configKeyOf(captured_config);
        if (old_key !== conversion_recovery.sourceConfigKey) return;
        const token = ++conversion_token_ref.current;
        conversion_pending_ref.current = true;
        setConversionPending(true);
        try {
            const checked = await askEngine({ kind: 'repeated-unit-conversion', config: captured_config });
            if (!mounted_ref.current || token !== conversion_token_ref.current) return;
            const current = captureBuildMutation();
            if (current.build_id !== snapshot.build_id || current.revision !== snapshot.revision || current.form !== snapshot.form
                || document.querySelector('[data-edits-build]')) return;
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
            handleBuildReplaced();
            const committed_token = conversion_token_ref.current;
            conversion_recheck_ref.current = { token: committed_token, owner: captureBuildMutation(), key: configKeyOf(formDataToConfig(next)), complete };
        } catch (failure) {
            const current = captureBuildMutation();
            if (mounted_ref.current && token === conversion_token_ref.current && current.build_id === snapshot.build_id
                && current.revision === snapshot.revision && current.form === snapshot.form) {
                notify({ severity: 'error', text: `Could not check the conversion: ${failure instanceof Error ? failure.message : 'The engine did not answer.'} Your build has not changed. Try again, or select one complete copy in Factorio and paste it again. Keep Items per Second as the total rate.` });
            }
        } finally {
            if (mounted_ref.current && token === conversion_token_ref.current) {
                conversion_pending_ref.current = false;
                setConversionPending(false);
            }
        }
    }, [is_initialized, busy, conversion_recovery, mounted_ref, captureBuildMutation, commitBuildReplacement, offerUndoOfBuild, handleBuildReplaced, notify]);
    // Generate with the slower searches, checked first as Generate is: for this run only, or, kept on, by turning the
    // switch on in the form (one the check does not read, so it stays current)
    const handleSearchDeeper = useCallback((keep_on: boolean) => runChecked((config) => {
        if (keep_on) {
            // the form's key once the switch is on, so the results are not taken for out of date
            const kept = withDeeperSearch(config);
            updateOverrides('search_for_fewer_wake_ups', true);
            runSimulation(kept, run_stream_logs);
        } else {
            runSimulation(config, run_stream_logs, true);
        }
        setView('results');
    }), [runChecked, updateOverrides, runSimulation, run_stream_logs, setView]);
    return {
        target_counts, machines_max, destroyedItemNames, eligibleOutputs, fluid_setpoint,
        setpoint_reason, mined_item_names, validation_issues, problems, invalid_rate,
        refused_inserter_ids, refused, checking_for, conversion_pending, retireConversion,
        busy, checking, note, primary_action, checked_for_generate,
        focusTargetOnPage, goToTarget, fixOutputRoute, editOutputInserter, handleGoToProblem,
        handleCancel, handleCheckOnly, handleGenerate, handleSearchDeeper,
        generation_recovery, conversion_recovery, conversion_is_next_step, handleConvertRepeatedUnit,
    };
}
