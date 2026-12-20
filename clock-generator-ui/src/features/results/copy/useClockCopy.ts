import { useCallback, useMemo, useRef, useState } from 'react';
import { SHORT_PERIOD_CLOCK_ID } from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import { copyBlueprintLabelOf, rateWarningOf } from '@/utils/rateWarning';
import { fullClockName } from '@/utils/strategyNames';
import { ANNOUNCEMENTS } from '@/utils/workflowAnnouncement';
import { copyBytes, outputIdentity, type BlueprintVariant } from '../selection';
import { ruleTimingOf } from '@/utils/ruleTiming';
import type { CheckStatus } from '@/utils/checkThenGenerate';
import type { ValidationState } from '@/features/generation';
import { useAnnounce, useDismissMessage, useNotify } from '@/hooks/useMessages';
import { useCopyBlueprint, type BlueprintCopyFailure } from '@/hooks/useCopyBlueprint';

interface UseClockCopyArgs {
    build_id: string;
    input_key?: string;
    variant?: BlueprintVariant;
    best_variant?: BlueprintVariant;
    alternatives: ClockAlternativeView[];
    selected_alternative_index: number;
    recommended_index: number | null;
    is_running: boolean;
    blueprint_string: string | null;
    generated_for: GeneratedFor | null;
    /** What the clocks were made for while the build has changed since, else null */
    stale_for: GeneratedFor | null;
    validation: ValidationState;
    check_status: CheckStatus;
    selectAlternative: (index: number) => void;
}

/** Copy for the selected clock and, while a search runs, for the best clock so far; the workflow values are what the bar shows */
export function useClockCopy({
    build_id, input_key, variant, best_variant, alternatives, selected_alternative_index, recommended_index, is_running,
    blueprint_string: requested_bytes, generated_for, stale_for, validation, check_status,
    selectAlternative,
}: UseClockCopyArgs) {
    const announce = useAnnounce();
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const results_are_stale = stale_for !== null;

    // the selected clock as the bar, the card and the announcements name it
    const selected_clock = alternatives[selected_alternative_index];
    const blueprint_string = copyBytes(selected_clock, requested_bytes, variant);
    const selected_output = useMemo(() => selected_clock && outputIdentity(selected_clock), [selected_clock]);
    const selected_name = selected_clock ? fullClockName(selected_clock) : null;
    const rate_warning = rateWarningOf(selected_clock);
    const best_index = recommended_index ?? -1;
    const best_clock = alternatives[best_index];
    const copy_best_separately = is_running && best_index !== selected_alternative_index;
    const copy_selected_while_running = is_running && !copy_best_separately;
    const copy_label = copyBlueprintLabelOf(selected_clock, results_are_stale, copy_selected_while_running);
    const best_blueprint = copyBytes(best_clock, best_clock?.blueprintString ?? null, best_variant);
    const best_output = useMemo(() => best_clock && outputIdentity(best_clock), [best_clock]);
    const best_rate_warning = rateWarningOf(best_clock);
    const workflow_blueprint = copy_best_separately ? best_blueprint : blueprint_string;
    const show_disabled_best = is_running && workflow_blueprint === null && alternatives.some(clock => clock.id === SHORT_PERIOD_CLOCK_ID);

    // what the rule editor checks a rule against: the selected clock while it is for this build, else the last check
    const clocks_are_for_this_build = generated_for !== null && !results_are_stale;
    const timing_clock = clocks_are_for_this_build ? selected_clock ?? null : null;
    // the selected clock's install, drawn on the build's layout while the clocks are not old
    const layout_install = results_are_stale ? null : selected_clock?.install ?? null;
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
    const copy_identity = useMemo(() => ({
        build_id, input_key, generated_for, selected_output, blueprint_string, variant, stale_for,
    }), [build_id, input_key, generated_for, selected_output, blueprint_string, variant, stale_for]);
    const best_copy_identity = useMemo(() => ({
        build_id, input_key, generated_for, best_output, best_blueprint, best_variant, stale_for,
    }), [build_id, input_key, generated_for, best_output, best_blueprint, best_variant, stale_for]);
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
        stale_for, clocks_are_for_this_build, layout_install, selected_clock, selected_name, copy_label, copied: copy.copied || !copy_best_separately && best_copy.copied,
        workflow_blueprint, show_disabled_best, workflow_rate_warning: copy_best_separately ? best_rate_warning : rate_warning,
        workflow_label: copy_best_separately || show_disabled_best ? copyBlueprintLabelOf(best_clock, results_are_stale, true) : copy_label,
        workflow_copied: workflow_copy.copied || !copy_best_separately && best_copy.copied,
        checked_plan, rule_timing, manual_copy, setManualCopy, copy, workflow_copy, stale_copy,
    };
}
