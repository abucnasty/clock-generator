import { useEffect, useRef, useState } from 'react';
import { pendingStartupStep, STARTUP_TIMEOUT_MS, startupTimeoutText, type StartupProgress } from '../utils/startupSteps';

/**
 * Null while the page starts, and the text for the startup alert once `timeoutMs` has passed after mounting with a step
 * not done: the first such step. Once every step is done it stays null.
 */
export function useStartupTimeout(progress: StartupProgress, timeout_ms: number = STARTUP_TIMEOUT_MS): string | null {
    const [timed_out, setTimedOut] = useState<string | null>(null);
    const pending = pendingStartupStep(progress);
    // the timer reads the step as last rendered, not as it was when it was set
    const pending_ref = useRef(pending);
    useEffect(() => {
        pending_ref.current = pending;
    }, [pending]);
    const started = pending === null;
    useEffect(() => {
        if (started) return;
        const timer = setTimeout(() => {
            const step = pending_ref.current;
            if (step !== null) {
                console.error(`The page could not start: ${step} did not answer`);
                setTimedOut(startupTimeoutText(step, timeout_ms));
            }
        }, timeout_ms);
        return () => clearTimeout(timer);
    }, [started, timeout_ms]);
    return started ? null : timed_out;
}
