// The comparison tool of the verification preflight (scripts/preflight/join.ts), outside the generator: the join of the
// preflight's obligations to the rows the real checker publishes, with stopped, skipped and absent outcomes kept apart
// (Watson's groups stopped and absentRun), and the receipt contract (Watson's staleProof, Sherlock's S17 under pass, fail
// and unknown). The identities are fixture strings: no live receipt is issued or accepted.
import { describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../src/config/loader';
import { ConfigPaths } from '../../src/config/config-paths';
import { ConfigSchema, type Config } from '../../src/config/schema';
import { withoutOutsideSupply } from '../../src/config/outside-supply';
import { checkedLanesOf } from '../../src/crafting/checked-lanes';
import { preflightOf, type PreflightResult, type PreflightScope } from '../../src/crafting/preflight/verification-preflight';
import { boundScope, joinCall, receiptHash, requestReceipt, resolveReceipt, type ReceiptIdentity, type ReceiptNode } from '../../scripts/preflight/join';

type Lanes = Extract<PreflightResult, { lanes: unknown }>;
const sample = async (name: keyof typeof ConfigPaths) => ConfigSchema.parse(structuredClone(await loadConfigFromFile(ConfigPaths[name]))) as Config;
const lanesOf = (config: Config): Lanes => {
    const result = preflightOf(config);
    if (!('lanes' in result)) throw new Error(JSON.stringify(result));
    return result;
};
/** The rows the real checker publishes for a judgement: none, a stopped one, or a held or failed copy */
const probe = (config: Config, holds: boolean, judged: unknown) =>
    checkedLanesOf({ config, holds, judged_config: { judged_config_sha256: '0'.repeat(64) }, judged: judged as never, window_cycle_ticks: 324, copies_trial: null })?.rows ?? [];

function stopped(config: Config, held: boolean, code?: string) {
    const error = { kind: 'not_checked', reason: 'fixture', text: 'fixture', code };
    const rows = probe(config, held, { stopped: error });
    const joined = joinCall(lanesOf(config), { rows, held, stopped: { code: code ?? 'check_stopped' } });
    expect(joined.rows.every(row => !row.step_eligible)).toBe(true);
    return Object.fromEntries(joined.rows.map(row => [row.k, row.code]));
}

describe('outcomes kept apart through the real row builder', () => {
    it('W:stopped a stopped check, a missing feature, a failed one copy, a masked spacing and a build-fed lane', async () => {
        const metered = await sample('UTILITY_SCIENCE_320_METERED_TAKERS');
        const stop = stopped(metered, true), unsupported = stopped(metered, true, 'missing_feature'), skip = stopped(metered, false);
        expect(stop['1/1']).toBe('check_stopped');
        expect(unsupported['1/1']).toBe('missing_feature');
        expect(stop['4/1']).toBe('drops_more_than_lane_carries');
        expect(Object.values(skip).every(code => code === 'one_copy_does_not_hold')).toBe(true);
        const masked = stopped(await sample('IRON_BACTERIA_380_CULTIVATION'), false);
        expect(Object.values(masked).every(code => code === 'taker_spacing_unknown')).toBe(true);
        // Automation 120 as it was before the sample stated belt 1 per copy (#1196): the build drops onto a shared belt
        const buildFed = await sample('AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER');
        for (const lane of buildFed.belts.find(belt => belt.id === 1)!.lanes) delete (lane as { sharing?: string }).sharing;
        expect(stopped(buildFed, true)['1/1']).toBe('build_drops_onto_belt');
    });

    it('W:absentRun with no run, the pickup lanes are outside the model and the output belt is not run', async () => {
        const config = withoutOutsideSupply(await sample('AUTOMATION_SCIENCE_240'));
        const joined = joinCall(lanesOf(config), { rows: probe(config, true, null), held: true });
        expect(joined.rows.map(row => row.code)).toEqual(['lane_not_in_model', 'lane_not_in_model', 'output_belt_not_run', 'output_belt_not_run']);
        expect(joined.rows.every(row => !row.step_eligible)).toBe(true);
    });

    it('an unexplained join fails: an extra row, a missing row', async () => {
        const config = withoutOutsideSupply(await sample('AUTOMATION_SCIENCE_240'));
        const preflight = lanesOf(config), rows = probe(config, true, null);
        expect(() => joinCall(preflight, { rows: rows.slice(1), held: true })).toThrow(/missing/);
        expect(() => joinCall({ ...preflight, obligations: preflight.obligations.slice(1) }, { rows, held: true })).toThrow(/extra/);
    });
});

const IDENTITY: ReceiptIdentity = { engine: 'fixture-engine', policy: 'fixture-policy', clock: 'fixture-clock', candidate: 'fixture-candidate',
    method: 'shared_pickup', config: 'fixture-config', run: 'fixture-A' };

describe('receipts: pass, fail or unknown', () => {
    const scopesOf = (preflight: Lanes, source: string) => preflight.scopes.flatMap(s => 'checks' in s ? [boundScope(s as PreflightScope, source)] : []);

    it('W:staleProof only a registered, complete chain to the exact scope, lane and identity resolves', async () => {
        const config = await sample('AUTOMATION_SCIENCE_240');
        const scopes = scopesOf(lanesOf(config), receiptHash(config));
        const [scope, other] = scopes, lane = scope.checks[0];
        const binding = requestReceipt(scope, lane, IDENTITY);
        expect(binding).not.toBeNull();
        const nodes = new Map<string, ReceiptNode>();
        const add = (node: ReceiptNode) => { nodes.set(receiptHash(node), node); return receiptHash(node); };
        const run: ReceiptNode = { kind: 'run', binding: binding!, outcome: 'pass', complete: true };
        const proof: ReceiptNode = { kind: 'proof', binding: binding!, source: add(run), complete: true };
        const ref = add(proof);
        expect(resolveReceipt(binding, ref, nodes)).toBe('pass');
        expect(resolveReceipt(binding, add({ ...run, outcome: 'fail' }), nodes)).toBe('fail');
        const rejected: string[] = [];
        const unknown = (label: string, expected: string | null, reference: string) => {
            expect(resolveReceipt(expected, reference, nodes), label).toBe('unknown');
            rejected.push(label);
        };
        for (const k of Object.keys(IDENTITY) as (keyof ReceiptIdentity)[]) unknown(k, requestReceipt(scope, lane, { ...IDENTITY, [k]: 'other' }), ref);
        unknown('copy', requestReceipt(other, other.checks[0], IDENTITY), ref);
        unknown('lane', requestReceipt(scope, scope.checks[1], IDENTITY), ref);
        for (const k of ['reading', 'layout', 'source', 'partial', 'membership'] as const) {
            const { scope_id: _id, ...body } = structuredClone(scope);
            if (k === 'membership') (body.checks[0].taker_ids as number[]).push(88);
            else if (k === 'partial') body.partial = !body.partial;
            else (body as Record<string, unknown>)[k] = 'changed';
            const changed = { ...body, scope_id: receiptHash(body) };
            unknown(k, requestReceipt(changed, changed.checks[0], IDENTITY), ref);
        }
        unknown('missing', binding, 'unregistered:1');
        unknown('missing ancestor', binding, add({ ...proof, source: 'unregistered:1' } as ReceiptNode));
        unknown('wrong ancestor', binding, add({ ...proof, source: add({ ...run, binding: 'stale' }) } as ReceiptNode));
        unknown('partial receipt', binding, add({ ...run, complete: false }));
        unknown('bad pass', binding, add({ ...proof, outcome: 'pass' } as ReceiptNode));
        nodes.set((proof as { source: string }).source, { ...run, outcome: 'fail' });
        unknown('modified parent', binding, ref);
        expect(rejected).toHaveLength(20);
        // a part copy whose members are assumed can take no receipt (Utility 480 as it was before the sample stated taker positions)
        const unpositionedLds = await sample('UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN');
        for (const arm of unpositionedLds.inserters) delete (arm as { position?: unknown }).position;
        const lds = scopesOf(lanesOf(unpositionedLds), 'lds');
        const part = lds.find(s => s.partial)!;
        expect(requestReceipt(part, part.checks[0], IDENTITY)).toBeNull();
    });

    it('S17 one completed named check is local to its copy, lane, input, engine and candidate', async () => {
        const config = await sample('AUTOMATION_SCIENCE_240');
        const [a, b] = scopesOf(lanesOf(config), receiptHash(config));
        const [lane, other] = a.checks;
        expect(a.copy).not.toBe(b.copy);
        const binding = requestReceipt(a, lane, IDENTITY)!;
        const nodes = new Map<string, ReceiptNode>();
        const add = (node: ReceiptNode) => { nodes.set(receiptHash(node), node); return receiptHash(node); };
        const failed = add({ kind: 'run', binding, outcome: 'fail', complete: true });
        expect(resolveReceipt(binding, failed, nodes)).toBe('fail');
        for (const broken of [{ outcome: 'pending' }, { complete: false }, { binding: '' }]) {
            expect(resolveReceipt(binding, add({ kind: 'run', binding, outcome: 'fail', complete: true, ...broken } as ReceiptNode), nodes)).toBe('unknown');
        }
        expect(resolveReceipt(binding, add({ kind: 'proof', binding, source: failed, complete: true }), nodes)).toBe('fail');
        expect(resolveReceipt(binding, add({ kind: 'proof', binding, source: '', complete: true }), nodes)).toBe('unknown');
        expect(resolveReceipt(requestReceipt(b, b.checks[0], IDENTITY), failed, nodes)).toBe('unknown');
        expect(resolveReceipt(requestReceipt(a, other, IDENTITY), failed, nodes)).toBe('unknown');
        expect(resolveReceipt(requestReceipt(a, lane, { ...IDENTITY, candidate: 'clock-two' }), failed, nodes)).toBe('unknown');
        expect(resolveReceipt(requestReceipt(a, lane, { ...IDENTITY, engine: 'other' }), failed, nodes)).toBe('unknown');
        expect(resolveReceipt(requestReceipt({ ...a, source: 'modified' }, lane, IDENTITY), failed, nodes)).toBe('unknown');
        // the preflight itself never says supported
        expect(JSON.stringify(lanesOf(config))).not.toContain('"supported"');
    });
});
