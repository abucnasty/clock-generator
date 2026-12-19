import { useCallback, useMemo, useRef, useState } from 'react';
import { SHORT_PERIOD_CLOCK_ID } from 'clock-generator/light';
import type { ClockAlternativeView } from '../worker/types';
import type { GeneratedFor } from '../utils/resultsStaleness';
import { copyBlueprintLabelOf, rateWarningOf } from '../utils/rateWarning';
import { occurrenceOf } from '../utils/recommendedClock';
import { fullClockName } from '../utils/strategyNames';
import { ANNOUNCEMENTS } from '../utils/workflowAnnouncement';
import { ruleTimingOf } from '../utils/ruleTiming';
import type { CheckStatus } from '../utils/checkThenGenerate';
import type { ValidationState } from './useSimulationWorker';
import { useAnnounce, useDismissMessage, useNotify } from './useMessages';
import { useCopyBlueprint, type BlueprintCopyFailure } from './useCopyBlueprint';

interface UseAppClockCopyArgs {
    build_id: string;
    alternatives: ClockAlternativeView[];
    selected_alternative_index: number;
    recommended_index: number | null;
    is_running: boolean;
    blueprint_string: string | null;
    generated_for: GeneratedFor | null;
    results_are_stale: boolean;
    stale_for: GeneratedFor | null;
    validation: ValidationState;
    check_status: CheckStatus;
    selectAlternative: (index: number) => void;
}

export function useAppClockCopy({
    build_id, alternatives, selected_alternative_index, recommended_index, is_running,
    blueprint_string, generated_for, results_are_stale, stale_for, validation, check_status,
    selectAlternative,
}: UseAppClockCopyArgs) {
    const announce = useAnnounce();
    const notify = useNotify();
    const dismiss = useDismissMessage();

    // the selected clock as the bar, the card and the announcements name it
    const selected_clock = alternatives[selected_alternative_index];
    const selected_name = selected_clock ? fullClockName(selected_clock) : null;
    const rate_warning = rateWarningOf(selected_clock);
    const best_index = recommended_index ?? -1;
    const best_clock = alternatives[best_index];
    const copy_best_separately = is_running && best_index !== selected_alternative_index;
    const copy_selected_while_running = is_running && !copy_best_separately;
    const copy_label = copyBlueprintLabelOf(selected_clock, results_are_stale, copy_selected_while_running);
    const best_blueprint = best_clock?.ranking.no_enable_windows === true ? null : best_clock?.blueprintString ?? null;
    const best_rate_warning = rateWarningOf(best_clock);
    const workflow_blueprint = copy_best_separately ? best_blueprint : blueprint_string;
    const show_disabled_best = is_running && workflow_blueprint === null && alternatives.some(clock => clock.id === SHORT_PERIOD_CLOCK_ID);

    // what the rule editor checks a rule against: the selected clock while it is for this build, else the last check
    const timing_clock = generated_for !== null && !results_are_stale ? selected_clock ?? null : null;
    const checked_plan = validation.status === 'valid' && check_status === 'valid' ? validation.validation : null;
    const checked_cycle = checked_plan?.cycle_ticks ?? null;
    const checked_window_cycle = checked_plan?.window_cycle_ticks ?? null;
    const rule_timing = useMemo(
        () => ruleTimingOf({
            results: timing_clock
                ? { cycle_ticks: timing_clock.cycleTicks, window_cycle_ticks: timing_clock.simulationDurationTicks, windows: timing_clock.clockWindows }
                : null,
            check: checked_cycle !== null && checked_window_cycle !== null ? { cycle_ticks: checked_cycle, window_cycle_ticks: checked_window_cycle } : null,
        }),
        [timing_clock, checked_cycle, checked_window_cycle],
    );

    const [manual_copy, setManualCopy] = useState<BlueprintCopyFailure | null>(null);
    const copy_failure_message = useRef<number | null>(null);
    const retireCopyFailure = useCallback(() => {
        if (copy_failure_message.current !== null) dismiss(copy_failure_message.current);
        copy_failure_message.current = null;
        setManualCopy(null);
    }, [dismiss, setManualCopy]);
    const handleCopyFailed = useCallback((failure: BlueprintCopyFailure) => {
        copy_failure_message.current = notify({
            severity: 'error',
            text: 'Could not copy the blueprint. Select the string to copy it yourself.',
            action: { label: 'Select blueprint string', onClick: () => setManualCopy(failure) },
        });
    }, [notify, setManualCopy]);
    const selected_occurrence = selected_clock && occurrenceOf(selected_clock);
    const copy_identity = useMemo(() => ({ build: build_id, generatedFor: generated_for, clock: selected_clock?.id,
        occurrence: selected_occurrence, binding: selected_clock?.output_binding, blueprintString: blueprint_string, staleFor: stale_for }),
        [build_id, generated_for, selected_clock?.id, selected_occurrence, selected_clock?.output_binding, blueprint_string, stale_for]);
    const best_occurrence = best_clock && occurrenceOf(best_clock);
    const best_copy_identity = useMemo(() => ({ build: build_id, generatedFor: generated_for, clock: best_clock?.id,
        occurrence: best_occurrence, binding: best_clock?.output_binding, blueprintString: best_blueprint, staleFor: stale_for }),
        [build_id, generated_for, best_clock?.id, best_occurrence, best_clock?.output_binding, best_blueprint, stale_for]);
    const handleCopied = useCallback((warning: string | null, while_running: boolean, name: string | null) => {
        // the best clock so far stays selected: said, with its name
        const copied = while_running && name ? ANNOUNCEMENTS.copiedCurrentBest(name) : null;
        if (warning !== null) {
            // the warning's own message says that it was copied
            notify({ severity: 'warning', text: `${copied ?? 'Copied.'} ${warning}` });
        } else {
            announce(copied ?? ANNOUNCEMENTS.copied);
        }
    }, [notify, announce]);
    // copying the best clock so far picks it, as a click on its row does
    const pinSelected = useCallback(() => selectAlternative(selected_alternative_index), [selectAlternative, selected_alternative_index]);
    const copy = useCopyBlueprint({ blueprint_string, rate_warning, stale_for, running: copy_selected_while_running, copy_identity,
        onCopied: (warning, running) => handleCopied(warning, running, selected_name),
        onPinned: pinSelected, onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const best_copy = useCopyBlueprint({ blueprint_string: is_running ? best_blueprint : null, rate_warning: best_rate_warning,
        stale_for, running: is_running, copy_identity: is_running ? best_copy_identity : null,
        onCopied: (warning, running) => handleCopied(warning, running, best_clock ? fullClockName(best_clock) : null),
        onPinned: () => selectAlternative(best_index), onCopyFailed: handleCopyFailed, onCopyAttempt: retireCopyFailure });
    const workflow_copy = copy_best_separately ? best_copy : copy;
    const stale_copy = best_copy.confirming_stale ? best_copy : copy;

    return {
        selected_clock, selected_name, rate_warning, best_clock, copy_best_separately,
        copy_label, best_rate_warning, workflow_blueprint, show_disabled_best,
        checked_plan, rule_timing, manual_copy, setManualCopy,
        copy, best_copy, workflow_copy, stale_copy,
    };
}
