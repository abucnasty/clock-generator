import type { OrdinaryState } from 'clock-generator/light';
import { addWork, checkedWork, routeSearch, browserPlanner, browserReady, validateAdmission, type Admission, type BrowserInput, type Work } from 'search-route';

type Listing = NonNullable<OrdinaryState['result']>;
const none: Work = { calls: 0, members: 0, steps: 0, credits: 0, hits: 0, unknown: false };

// One asynchronous A4 search spans all passes. Its executor owns the nested
// worker dispatches. The initial plan and primary share one indivisible report.
function begin(request: BrowserInput, admission: Admission, start: () => void, outstanding: () => Work) {
    const input = browserReady(request);
    const admitted = validateAdmission(request, admission);
    return routeSearch<typeof input, null, Listing>(input, {
        admitted,
        ordinary: {
            ...browserPlanner(request),
            open() {
                start();
                return reply => {
                    if (!reply) return { kind: 'dispatch', tasks: [{ slot: 'generation', payload: null }] };
                    const outcome = reply.outcome;
                    if (outcome.kind === 'verified') return { kind: 'success', source: reply.task, result: outcome.evidence };
                    if (outcome.kind !== 'observed') throw new Error('Missing ordinary listing');
                    const result = outcome.observation as Listing;
                    const index = result.recommendation ?? result.display;
                    const displayed = index === null ? undefined : result.alternatives[index];
                    return { kind: displayed?.ranking.no_enable_windows ? 'no-clock' : 'exhausted', diagnostics: result };
                };
            },
        },
        retire: (_owner, pending) => pending.length ? outstanding() : undefined,
    });
}

export class BrowserAttempt {
    route?: ReturnType<typeof begin>;
    failure?: unknown;
    private issued = 0;
    private pending = new Set<number>();
    private measured = none;
    private closed = false;
    inconsistent = false;

    get work(): Work {
        return this.pending.size ? { ...this.measured, unknown: true } : this.measured;
    }

    issue() {
        if (this.closed) throw new Error('Retired generation');
        this.pending.add(++this.issued);
        return this.issued;
    }

    count(dispatch: number, reported?: Work) {
        if (this.closed || !this.pending.delete(dispatch)) return false;
        const checked = checkedWork(reported);
        this.inconsistent ||= reported !== undefined && checked.invalid;
        this.measured = addWork(this.measured, checked.work);
        return true;
    }

    start<T>(request: BrowserInput, admission: Admission, open: () => T): T {
        if (this.closed || this.route) throw new Error('Generation already opened');
        let state!: T;
        this.route = begin(request, admission, () => { state = open(); }, () => this.work);
        const result = this.route.result;
        if (result && 'error' in result) throw result.error;
        if (!this.route.owner) throw new Error('Ordinary generation unavailable');
        return state;
    }

    finish(result: Listing) {
        const route = this.route;
        const task = route?.pending[0];
        if (this.closed || !route || !task) return false;
        if (this.inconsistent) {
            this.stop('inconsistent', 'Invalid simulator work');
            return false;
        }
        this.closed = true;
        const choice = result.recommendation ?? result.display;
        const row = choice === null ? undefined : result.alternatives[choice];
        if (!route.complete(task, result.recommendation === null || !row || row.ranking.no_enable_windows
            ? { kind: 'observed', observation: result }
            : { kind: 'verified', evidence: result }, this.work)) return false;
        const terminal = route.result;
        return terminal?.kind === 'success' || terminal?.kind === 'exhausted' || terminal?.kind === 'no-clock';
    }

    stop(kind: 'crash' | 'inconsistent' | 'cancel' | 'edit', error?: unknown) {
        if (this.closed) return;
        this.closed = true;
        this.failure = error;
        if (kind === 'crash' && this.inconsistent) kind = 'inconsistent';
        const route = this.route;
        const task = route?.pending[0];
        if (!route || !task) return;
        if (kind === 'cancel' || kind === 'edit') route.cancel(kind);
        else route.complete(task, { kind, error }, { ...this.work, unknown: true });
    }
}
