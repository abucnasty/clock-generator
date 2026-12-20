import { expect, it, vi } from 'vitest';
import { ORDINARY_MODEL_VERSION, type OrdinaryState } from 'clock-generator/light';
import { admitBrowser, continueBrowser, validateAdmission } from 'clock-generator/search-route';
import { BrowserAttempt } from './browserAttempt';

const request = { run: '7', attempt: 1, stage: 'default', model: ORDINARY_MODEL_VERSION,
    original: {}, effective: {}, options: {}, data: 'revision', tasks: [], cycle: 60,
    deeper: false, exhaustive: false, pass: 0 } as const;
const input = { ...request, normalized: {}, engine: 'engine', verification: true, available: true };
const decision = admitBrowser(input);
const prefix = { calls: 2, members: 4, credits: 19, hits: 1, steps: 13, unknown: true };

it('opens once after preparation and keeps the exact assembled result across pass changes', () => {
    const attempt = new BrowserAttempt();
    const primary = attempt.issue();
    expect(attempt.route).toBeUndefined();
    const open = vi.fn(() => 'search');
    expect(attempt.start(input, decision, open)).toBe('search');
    expect(open).toHaveBeenCalledOnce();
    const retry = attempt.issue();
    expect(retry).toBeGreaterThan(primary);
    expect(attempt.count(retry, prefix)).toBe(true);
    expect(attempt.count(retry, prefix)).toBe(false);
    attempt.count(primary, prefix);
    const result = { alternatives: [{ ranking: {} }], recommendation: 0, display: 0 } as unknown as NonNullable<OrdinaryState['result']>;
    expect(attempt.finish(result)).toBe(true);
    expect(attempt.route?.result).toMatchObject({ kind: 'success', result });
    expect(attempt.route?.work).toEqual({ calls: 4, members: 8, credits: 38, hits: 2, steps: 26, unknown: true });
    expect(attempt.count(primary, prefix)).toBe(false);
    expect(attempt.route?.attempts).toHaveLength(1);
});

it.each(['crash', 'cancel', 'edit'] as const)('retires %s once with an abandoned sibling', kind => {
    const attempt = new BrowserAttempt();
    const primary = attempt.issue();
    attempt.start(input, decision, () => ({}));
    const abandoned = attempt.issue();
    attempt.count(primary, { ...prefix, unknown: false });
    attempt.stop(kind, 'primary fault');
    attempt.stop('cancel');
    expect(attempt.route?.result?.kind).toBe(kind);
    expect(attempt.route?.work).toEqual(prefix);
    expect(attempt.count(abandoned, prefix)).toBe(false);
    expect(attempt.route?.attempts).toHaveLength(1);
});

it('retains pre-plan losses without opening a search', () => {
    const attempt = new BrowserAttempt();
    attempt.count(attempt.issue(), prefix);
    attempt.stop('crash', 'preparation failed');
    expect(attempt.route).toBeUndefined();
    expect(attempt.work).toEqual(prefix);
    expect(attempt.failure).toBe('preparation failed');
});

it.each([[true, 'no-clock'], [false, 'exhausted']] as const)('keeps no-window diagnostics distinct (%s)', (empty, kind) => {
    const attempt = new BrowserAttempt();
    attempt.start(input, decision, () => ({}));
    const result = { alternatives: [{ ranking: { no_enable_windows: empty } }], recommendation: null, display: 0 } as unknown as NonNullable<OrdinaryState['result']>;
    expect(attempt.finish(result)).toBe(true);
    expect(attempt.route?.result).toMatchObject({ kind, diagnostics: result });
    expect(attempt.route?.work.unknown).toBe(false);
});

it('preserves a measured prefix on invalid work and refuses publication', () => {
    const attempt = new BrowserAttempt();
    attempt.start(input, decision, () => ({}));
    attempt.count(attempt.issue(), { ...prefix, calls: -1 });
    const result = { alternatives: [], recommendation: null, display: null } as unknown as NonNullable<OrdinaryState['result']>;
    expect(attempt.finish(result)).toBe(false);
    expect(attempt.route?.result?.kind).toBe('inconsistent');
    expect(attempt.route?.work).toEqual({ ...prefix, calls: 0 });
});

it('rejects a substituted owner or changed controls before opening', () => {
    const attempt = new BrowserAttempt();
    const open = vi.fn();
    expect(() => attempt.start(input, { ...decision, owner: { ...decision.owner, request: '8' } }, open)).toThrow();
    expect(() => attempt.start({ ...input, effective: { changed: true } }, decision, open)).toThrow();
    expect(open).not.toHaveBeenCalled();
    expect(attempt.route).toBeUndefined();
});

it.each([{ available: false }, { verification: false }, { engine: 'stale' }, { data: 'other' },
    { normalized: { different: true } }, { effective: { different: true } }, { original: { different: true } },
    { options: { streamLogs: true } }])('rejects changed continuation binding %j', change => {
    const next = { ...input, ...change, pass: 1, wait: 300 };
    expect(() => continueBrowser(next, structuredClone(decision.owner))).toThrow();
    expect(() => validateAdmission(next, decision)).toThrow();
});

it('allows a new pass, wait and listing on the retained owner', () => {
    const next = { ...input, pass: 1, wait: 300, listing: { swings: 2 } };
    const resumed = continueBrowser(next, structuredClone(decision.owner));
    expect(validateAdmission(next, resumed)).toEqual(decision.owner);
    expect(() => validateAdmission(next, decision)).toThrow();
});
