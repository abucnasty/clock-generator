import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GeneratedFor } from '../utils/resultsStaleness';

/** How long every Copy button says "Copied" */
const COPIED_MS = 2000;

export interface BlueprintCopyFailure {
    blueprint_string: string;
    rate_warning: string | null;
    stale_for: GeneratedFor | null;
    running: boolean;
}

interface CopyBlueprintOptions {
    blueprint_string: string | null;
    rate_warning: string | null;
    stale_for: GeneratedFor | null;
    running: boolean;
    /** Opaque identity of the build, run and selected output; stable while that output is unchanged */
    copy_identity: object | null;
    onCopied: (rateWarning: string | null, whileRunning: boolean) => void;
    /** Called only after a successful write of the current best clock */
    onPinned?: () => void;
    onCopyFailed: (failure: BlueprintCopyFailure) => void;
    /** Retires this owner's previous recovery feedback once per nonempty request, before confirmation or writing */
    onCopyAttempt?: () => void;
}

interface CopyBlueprint {
    copied: boolean;
    request: () => void;
    confirming_stale: boolean;
    confirm: () => void;
    cancel: () => void;
}

interface Attempt {
    sequence: number;
    identity: object | null;
    snapshot: BlueprintCopyFailure;
}

/** One copy operation shared by all Copy buttons, including confirmation and failed-attempt recovery. */
export function useCopyBlueprint(options: CopyBlueprintOptions): CopyBlueprint {
    const latest = useRef(options);
    useLayoutEffect(() => { latest.current = options; });
    const sequence = useRef(0);
    const confirmation = useRef<Attempt | null>(null);
    const mounted = useRef(true);
    const [copied_for, setCopiedFor] = useState<Attempt | null>(null);
    const [confirming_for, setConfirmingFor] = useState<Attempt | null>(null);
    if (confirming_for && confirming_for.identity !== options.copy_identity) setConfirmingFor(null);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => {
        mounted.current = true;
        const pending_requests = sequence;
        return () => {
            mounted.current = false;
            pending_requests.current++;
            clearTimeout(timer.current);
        };
    }, []);

    const copy = useCallback(async (attempt: Attempt) => {
        try {
            // A synchronous API throw or missing clipboard is the same recoverable failure as a rejected write.
            await navigator.clipboard.writeText(attempt.snapshot.blueprint_string);
        } catch {
            if (mounted.current && sequence.current === attempt.sequence) {
                latest.current.onCopyFailed(attempt.snapshot);
            }
            return;
        }
        if (!mounted.current || sequence.current !== attempt.sequence || latest.current.copy_identity !== attempt.identity) return;
        setCopiedFor(attempt);
        if (attempt.snapshot.running) latest.current.onPinned?.();
        latest.current.onCopied(attempt.snapshot.rate_warning, attempt.snapshot.running);
        timer.current = setTimeout(() => setCopiedFor(null), COPIED_MS);
    }, []);

    const request = useCallback(() => {
        const current = latest.current;
        if (!current.blueprint_string) return;
        const attempt: Attempt = {
            sequence: ++sequence.current,
            identity: current.copy_identity,
            snapshot: {
                blueprint_string: current.blueprint_string,
                rate_warning: current.rate_warning,
                stale_for: current.stale_for,
                running: current.running,
            },
        };
        clearTimeout(timer.current);
        setCopiedFor(null);
        setConfirmingFor(null);
        confirmation.current = null;
        current.onCopyAttempt?.();
        if (attempt.snapshot.stale_for) {
            confirmation.current = attempt;
            setConfirmingFor(attempt);
        }
        else void copy(attempt);
    }, [copy]);
    const confirm = useCallback(() => {
        const attempt = confirmation.current;
        confirmation.current = null;
        setConfirmingFor(null);
        if (attempt && attempt.sequence === sequence.current && attempt.identity === latest.current.copy_identity) {
            void copy(attempt);
        }
    }, [copy]);
    const cancel = useCallback(() => {
        confirmation.current = null;
        setConfirmingFor(null);
    }, []);

    return {
        copied: copied_for !== null && copied_for.identity === options.copy_identity,
        request,
        confirming_stale: confirming_for !== null && confirming_for.identity === options.copy_identity,
        confirm,
        cancel,
    };
}
