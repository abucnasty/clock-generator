import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { OpenRange } from "../../data-types/open-range";
import { gcdNumberSigned } from "../../data-types/fraction";

export type WitnessBus = { q: number; p: number };
export type WitnessBand = readonly [lo: number, hi: number];
export type WitnessGate = { arm: string; bus: number; bands: readonly WitnessBand[]; open_at_phase_two: boolean };
export type WitnessProgram = {
    period: number;
    buses: readonly WitnessBus[];
    gates: readonly WitnessGate[];
    open_feeds: readonly string[];
};

const MAX_BUSES = 8;
const MAX_BANDS = 6;
const MAX_CONDITIONS = 220;
const SIGNAL_LIMIT = 2n ** 31n;

export function phaseOf(tick: number, period: number): number {
    const phase = tick % period;
    return phase < 0 ? phase + period : phase;
}

export function validWitnessBus({ q, p }: WitnessBus, period: number): boolean {
    return Number.isSafeInteger(period) && period >= 4 && BigInt(period) < SIGNAL_LIMIT
        && Number.isSafeInteger(q) && Number.isSafeInteger(p) && q > 0 && q < p
        && period % p === 0 && gcdNumberSigned(q, p) === 1 && BigInt(q) * BigInt(period) < SIGNAL_LIMIT;
}

function busOf(hands: number, slots: number, period: number): WitnessBus | null {
    const denominator = slots * period;
    if (!Number.isSafeInteger(hands) || hands < 1 || !Number.isSafeInteger(denominator)) return null;
    const gcd = gcdNumberSigned(hands, denominator);
    const bus = { q: hands / gcd, p: denominator / gcd };
    return validWitnessBus(bus, period) ? bus : null;
}

function residueAt({ q, p }: WitnessBus, phase: number): number {
    return phaseOf(q * (phase - 3), p);
}

/** Linear bands in the decider's one-based input domain. */
function bandsOf(flags: Uint8Array): WitnessBand[] {
    const bands: WitnessBand[] = [];
    for (let i = 0; i < flags.length; i++) {
        if (!flags[i]) continue;
        const first = i + 1;
        while (flags[i + 1]) i++;
        bands.push([first, i + 1]);
    }
    return bands;
}

function foldMask(mask: Uint8Array, bus: WitnessBus) {
    const values = new Uint8Array(bus.p);
    // Zero means unseen, so both open and closed observations can contradict a previous turn of the bus.
    for (let phase = 0; phase < mask.length; phase++) {
        const r = residueAt(bus, phase);
        const value = 1 + mask[phase];
        if (values[r] && values[r] !== value) return null;
        values[r] = value;
    }
    return values.map(value => value - 1);
}

const bandOpens = (bands: readonly WitnessBand[], r: number) => bands.some(([lo, hi]) => lo <= r && r <= hi);

export function encodeWitnessGate(mask: Uint8Array, arm: string, bus: WitnessBus, index: number): WitnessGate | null {
    if (!validWitnessBus(bus, mask.length)) return null;
    const flags = foldMask(mask, bus);
    if (flags === null || !flags.includes(0)) return null;
    const bands = bandsOf(flags);
    if (bands.length === 0 || bands.length > MAX_BANDS) return null;
    const cold = bandOpens(bands, 1);
    if ((cold && !mask[2]) || bandOpens(bands, 1 + bus.q) !== Boolean(mask[3])) return null;
    return { arm, bus: index, bands, open_at_phase_two: Boolean(mask[2]) && !cold };
}

export function terminalWitnessBus(mask: Uint8Array, hands: number, slots?: number): WitnessBus | null {
    if (!Number.isSafeInteger(hands) || hands < 1 || hands > mask.length) return null;
    // An observed schedule can have a slot template longer than one arm swing.
    let tried = 0;
    for (let m = slots ?? 1; m <= (slots ?? hands) && tried < MAX_BUSES; m++) {
        if (hands % m !== 0) continue;
        tried++;
        const bus = busOf(hands, m, mask.length);
        if (bus !== null && encodeWitnessGate(mask, "", bus, 0) !== null) return bus;
    }
    return null;
}

export function producerWitnessBus(period: number, hands: readonly number[]): WitnessBus | null {
    if (hands.length === 0 || hands.some(amount => amount !== hands[0])) return null;
    return busOf(hands[0], 1, period);
}

export function witnessBit(program: WitnessProgram, gate: WitnessGate, phase: number): boolean {
    return bandOpens(gate.bands, 1 + residueAt(program.buses[gate.bus], phaseOf(phase, program.period)));
}

export function witnessWindows(program: WitnessProgram): Map<string, OpenRange[]> {
    const { period } = program;
    return new Map(program.gates.map(gate => {
        const mask = Uint8Array.from({ length: period }, (_, tick) => Number(witnessBit(program, gate, tick + CIRCUIT_LATENCY_TICKS)));
        return [gate.arm, bandsOf(mask).map(([lo, hi]) => OpenRange.from(lo - 1, hi - 1))];
    }));
}

export function witnessConditionCount(gates: readonly WitnessGate[]): number {
    // Two conditions on the counter and two on the common filter.
    return 4 + gates.reduce((sum, gate) => sum + 2 * gate.bands.length + Number(gate.open_at_phase_two), 0);
}

export function coverWitnessMasks(period: number, candidates: readonly WitnessBus[], masks: ReadonlyMap<string, Uint8Array>,
    open_feeds: readonly string[]): WitnessProgram | null {
    const buses = [...new Map(candidates.filter(bus => validWitnessBus(bus, period))
        .map(bus => [`${bus.p}:${bus.q}`, bus])).values()].sort((a, b) => a.p - b.p || a.q - b.q);
    if (buses.length === 0 || buses.length > MAX_BUSES || masks.size === 0) return null;
    const choices = [...masks].map(([arm, mask]) => buses.flatMap((bus, i) => {
        const gate = mask.length === period ? encodeWitnessGate(mask, arm, bus, i) : null;
        return gate === null ? [] : [gate];
    }).sort((a, b) => witnessConditionCount([a]) - witnessConditionCount([b]) || a.bus - b.bus));
    if (choices.some(row => row.length === 0)) return null;
    let best: { program: WitnessProgram; indexes: number[]; cost: number } | undefined;
    for (let subset = 1; subset < 2 ** buses.length; subset++) {
        const indexes = buses.flatMap((_, i) => subset & (1 << i) ? [i] : []);
        if (best && indexes.length > best.indexes.length) continue;
        const gates = choices.flatMap(row => row.find(gate => subset & (1 << gate.bus)) ?? []);
        if (gates.length !== choices.length) continue;
        const cost = witnessConditionCount(gates);
        if (cost > MAX_CONDITIONS) continue;
        if (best && indexes.length === best.indexes.length) {
            const first_difference = indexes.findIndex((index, i) => index !== best!.indexes[i]);
            if (cost > best.cost || (cost === best.cost && (first_difference < 0 || indexes[first_difference] > best.indexes[first_difference]))) continue;
        }
        best = { program: { period, buses: indexes.map(i => buses[i]),
            gates: gates.map(gate => ({ ...gate, bus: indexes.indexOf(gate.bus) })), open_feeds }, indexes, cost };
    }
    return best?.program ?? null;
}

interface Gap { first: number; length: number }

function gapsOf(used: Set<number>, p: number): Gap[] {
    const sorted = [...used].sort((a, b) => a - b);
    return sorted.map((last, i) => ({
        first: (last + 1) % p,
        length: phaseOf(sorted[(i + 1) % sorted.length] - last - 1, p),
    })).filter(gap => gap.length > 0).sort((a, b) => b.length - a.length || a.first - b.first);
}

function fillGap(flags: Uint8Array, gap: Gap, bit: number): void {
    for (let i = 0; i < gap.length; i++) flags[(gap.first + i) % flags.length] = bit;
}

export interface DirectWitnessMask {
    flags: Uint8Array;
    removed: readonly Gap[];
}

export function directWitnessMask(protected_ticks: ReadonlySet<number>, bus: WitnessBus): DirectWitnessMask {
    const { q, p } = bus;
    const used = new Set([...protected_ticks].map(tick => phaseOf(q * tick, p)));
    const flags = new Uint8Array(p).fill(1);
    const removed = gapsOf(used, p).slice(0, 2).map(gap => ({ ...gap, first: phaseOf(gap.first - 3 * q, p) }));
    for (const gap of removed) fillGap(flags, gap, 0);
    while (bandsOf(flags).length > MAX_BANDS) fillGap(flags, removed.pop()!, 1);
    for (const gap of gapsOf(new Set([...used].map(r => phaseOf(r - 3 * q, p))), p)) {
        if (gap.length < 8 || removed.some(previous => previous.first === gap.first)) continue;
        fillGap(flags, gap, 0);
        if (bandsOf(flags).length > MAX_BANDS) fillGap(flags, gap, 1);
        else removed.push(gap);
    }
    return { flags, removed };
}

export function widenDirectWitnessMask(mask: DirectWitnessMask, bus: WitnessBus, missed_phase?: number): DirectWitnessMask | null {
    const { flags, removed } = mask;
    if (removed.length === 0) return null;
    const r = missed_phase === undefined ? undefined : residueAt(bus, missed_phase);
    const adjacent = r === undefined ? -1 : removed.reduce((found, gap, i) =>
        phaseOf(r - gap.first + 1, bus.p) <= gap.length + 1 ? i : found, -1);
    const index = adjacent < 0 ? removed.length - 1 : adjacent;
    const next = flags.slice();
    fillGap(next, removed[index], 1);
    return { flags: next, removed: removed.filter((_, i) => i !== index) };
}

export function expandWitnessFlags(flags: Uint8Array, bus: WitnessBus, period: number): Uint8Array {
    return Uint8Array.from({ length: period }, (_, tick) => flags[residueAt(bus, tick)]);
}

export function mixedWitnessWidth(openings: readonly number[], protected_ticks: ReadonlySet<number>, period: number): number {
    let preceding = openings.at(-1)! - period;
    let next = 0;
    let width = 0;
    for (let tick = 0; tick < period; tick++) {
        while (next < openings.length && openings[next] <= tick + 1) preceding = openings[next++];
        if (tick === period - 1 && openings[0] === 0) preceding = period;
        if (protected_ticks.has(tick)) width = Math.max(width, tick - preceding);
    }
    return width;
}

export function mixedWitnessMask(openings: readonly number[], width: number, period: number): Uint8Array {
    const mask = new Uint8Array(period);
    for (let i = 0; i < openings.length; i++) {
        const opening = openings[i];
        const next = openings[i + 1] ?? openings[0] + period;
        for (let tick = opening - 1; tick <= Math.min(opening + width, next - 2); tick++) mask[phaseOf(tick, period)] = 1;
    }
    return mask;
}

export function nextWitnessWidth(width: number, peers: readonly number[], swing: number, full_duty: number): number {
    const peer = Math.min(...peers.filter(candidate => candidate > width));
    return Math.min(full_duty, Number.isFinite(peer) ? peer : width + Math.max(1, Math.ceil(swing / 4)));
}
