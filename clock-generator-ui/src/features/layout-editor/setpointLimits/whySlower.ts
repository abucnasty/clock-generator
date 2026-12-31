import { sameItem, sameRecipe } from 'clock-generator/light';
import type { ImportSpeed } from 'clock-generator/browser';
import { speedBonusPercent } from '@/utils/drillsSection';
import { craftingMachineOf, qualityLabel } from '@/utils/machinePrototype';
import { formatNumberText, ALL_DECIMALS } from '@/utils/numberText';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import { countOf } from '@/utils/undoSnapshot';
import type { CraftingMachineData } from '@/worker/types';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';

type Producer = EntityOf<'machine' | 'drill'>;
type SpeedParts = Omit<ImportSpeed, 'list' | 'id'>;

interface NameLookup {
    readonly iconLabel: (name: string) => string;
}

export interface PeerComparison {
    readonly peer: Producer;
    readonly reason: string;
}

export interface PeerCompareOptions {
    readonly marked: ReadonlySet<number>;
    readonly pool_peers?: ReadonlySet<number>;
    readonly crafting_machines?: CraftingMachineData;
}

const DRILL_BASE_SPEED: Readonly<Record<string, number>> = {
    'burner-mining-drill': 0.25,
    'electric-mining-drill': 0.5,
    'big-mining-drill': 2.5,
};

const QUALITY_RANK: Readonly<Record<string, number>> = {
    normal: 0,
    uncommon: 1,
    rare: 2,
    epic: 3,
    legendary: 4,
};

const EPS = 1e-9;

function isCalculated(entity: Producer, facts: BuildFacts, field: 'crafting_speed' | 'speed_bonus' | 'productivity'): boolean {
    if (facts.stated_map?.has(`entity:${entity.entity_number}:${field}`)) return false;
    return (entity.stated as Partial<Record<string, unknown>>)[field] === undefined;
}

function qualityOf(entity: Producer): string {
    return (entity.kind === 'machine' ? entity.row?.quality : entity.quality) ?? 'normal';
}

function baseSpeedOf(entity: Producer, parts: SpeedParts | null, crafting_machines?: CraftingMachineData): number | null {
    if (entity.kind === 'drill') return DRILL_BASE_SPEED[entity.prototype] ?? null;
    if (parts?.speed?.base_speed !== undefined) return parts.speed.base_speed;
    return crafting_machines === undefined ? null : (craftingMachineOf(crafting_machines, entity.prototype)?.crafting_speed ?? null);
}

function machineEffectiveRate(entity: EntityOf<'machine'>): number {
    return entity.row === null ? 0 : entity.row.crafting_speed * (1 + entity.row.productivity / 100);
}

function drillMiningSpeed(entity: EntityOf<'drill'>): number {
    return entity.row === null ? 0 : (DRILL_BASE_SPEED[entity.prototype] ?? 1) * (1 + entity.row.speed_bonus);
}

function drillEffectiveRate(entity: EntityOf<'drill'>): number {
    return entity.row === null ? 0 : drillMiningSpeed(entity) * (1 + entity.row.productivity / 100);
}

function speedModuleCause(own: SpeedParts | null, peer: SpeedParts | null): string | null {
    const own_mod = own?.speed?.modules ?? own?.speed_bonus?.modules;
    const peer_mod = peer?.speed?.modules ?? peer?.speed_bonus?.modules;
    if (own_mod === undefined || peer_mod === undefined || !(own_mod < peer_mod - EPS)) return null;
    const own_pos = (own?.own_modules ?? []).filter(m => m.speed > 0).reduce((s, m) => s + m.count, 0);
    const peer_pos = (peer?.own_modules ?? []).filter(m => m.speed > 0).reduce((s, m) => s + m.count, 0);
    if (own?.own_modules !== undefined && peer?.own_modules !== undefined && own_pos < peer_pos && own_mod >= -EPS) {
        return own_pos === 0 ? `no speed modules instead of ${peer_pos}` : `${countOf(own_pos, 'speed module', 'speed modules')} instead of ${peer_pos}`;
    }
    return 'slower modules';
}

function beaconSpeedCause(own: SpeedParts | null, peer: SpeedParts | null): string | null {
    const own_b = own?.speed?.beacons ?? own?.speed_bonus?.beacons;
    const peer_b = peer?.speed?.beacons ?? peer?.speed_bonus?.beacons;
    if (own_b === undefined || peer_b === undefined || !(own_b < peer_b - EPS)) return null;
    const own_count = own!.beacons;
    const peer_count = peer!.beacons;
    if (own_count < peer_count) {
        return own_count === 0 ? `no beacons instead of ${peer_count}` : `${countOf(own_count, 'beacon', 'beacons')} instead of ${peer_count}`;
    }
    return 'weaker beacons';
}

function prodModuleCause(own: SpeedParts | null, peer: SpeedParts | null): string | null {
    if (own === null || peer === null) return null;
    const own_mod = own.productivity.own_modules ?? (own.productivity.modules - (own.productivity.beacons ?? 0));
    const peer_mod = peer.productivity.own_modules ?? (peer.productivity.modules - (peer.productivity.beacons ?? 0));
    if (!(own_mod < peer_mod - EPS)) return null;
    const own_count = (own.own_modules ?? []).filter(m => m.productivity > 0).reduce((s, m) => s + m.count, 0);
    const peer_count = (peer.own_modules ?? []).filter(m => m.productivity > 0).reduce((s, m) => s + m.count, 0);
    if (own.own_modules !== undefined && peer.own_modules !== undefined && own_count < peer_count) {
        return own_count === 0
            ? `no productivity modules instead of ${peer_count}`
            : `${countOf(own_count, 'productivity module', 'productivity modules')} instead of ${peer_count}`;
    }
    return 'weaker productivity modules';
}

function withCauses(number_text: string, causes: readonly string[]): string {
    return causes.length === 0 ? number_text : `${number_text} (${causes.join(', ')})`;
}

/** Picks one deterministic peer: most common faster config, breaking ties by fastest rate then lowest id. */
function pickRepresentativePeer<T extends Producer>(peers: readonly T[], rateOf: (entity: T) => number): T {
    const by_sig = new Map<string, { peer: T; count: number; rate: number }>();
    const orderOf = (entity: T) => entity.id ?? entity.entity_number;
    for (const peer of peers) {
        const rate = rateOf(peer);
        const sig = `${peer.prototype}|${qualityOf(peer)}|${rate.toPrecision(8)}`;
        const existing = by_sig.get(sig);
        if (existing) {
            existing.count += 1;
            if (orderOf(peer) < orderOf(existing.peer)) existing.peer = peer;
        } else {
            by_sig.set(sig, { peer, count: 1, rate });
        }
    }
    let best: { peer: T; count: number; rate: number } | null = null;
    for (const entry of by_sig.values()) {
        if (
            best === null
            || entry.count > best.count
            || (entry.count === best.count && entry.rate > best.rate + 1e-12)
            || (entry.count === best.count && Math.abs(entry.rate - best.rate) <= 1e-12 && orderOf(entry.peer) < orderOf(best.peer))
        ) {
            best = entry;
        }
    }
    return best!.peer;
}

/**
 * Picks one unmarked faster peer (same pool first if any) and reports numbers that count and are lower first,
 * followed in parentheses by causes only where that number is calculated (not stated) on both entities and the cause
 * acts on that number in the slower direction.
 */
export function whySlowerThanPeers(
    entity: Producer,
    entities: readonly EditorEntity[],
    facts: BuildFacts,
    names: NameLookup,
    options: PeerCompareOptions = { marked: new Set() },
): PeerComparison | null {
    if (entity.row === null) return null;
    const { marked, pool_peers, crafting_machines } = options;

    let peer: Producer;
    if (entity.kind === 'machine') {
        const own_rate = machineEffectiveRate(entity);
        const unmarked_faster = entities.filter((other): other is EntityOf<'machine'> =>
            other.kind === 'machine'
            && other.entity_number !== entity.entity_number
            && !marked.has(other.entity_number)
            && other.row !== null
            && entity.row !== null
            && other.row.recipe !== null
            && entity.row.recipe !== null
            && sameRecipe(other.row.recipe, entity.row.recipe)
            && machineEffectiveRate(other) > own_rate * (1 + EPS),
        );
        if (unmarked_faster.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : unmarked_faster.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : unmarked_faster, machineEffectiveRate);
    } else {
        const own_rate = drillEffectiveRate(entity);
        const unmarked_faster = entities.filter((other): other is EntityOf<'drill'> =>
            other.kind === 'drill'
            && other.entity_number !== entity.entity_number
            && !marked.has(other.entity_number)
            && other.row !== null
            && entity.row !== null
            && other.row.mined_item_name !== undefined
            && entity.row.mined_item_name !== undefined
            && sameItem(other.row.mined_item_name, entity.row.mined_item_name)
            && drillEffectiveRate(other) > own_rate * (1 + EPS),
        );
        if (unmarked_faster.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : unmarked_faster.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : unmarked_faster, drillEffectiveRate);
    }

    const own_parts = facts.speedPartsOf(entity);
    const peer_parts = facts.speedPartsOf(peer);
    const parts: string[] = [];

    if (entity.kind === 'machine' && peer.kind === 'machine' && entity.row !== null && peer.row !== null) {
        if (entity.row.crafting_speed < peer.row.crafting_speed * (1 - EPS)) {
            const causes: string[] = [];
            if (isCalculated(entity, facts, 'crafting_speed') && isCalculated(peer, facts, 'crafting_speed')) {
                const own_base = baseSpeedOf(entity, own_parts, crafting_machines);
                const peer_base = baseSpeedOf(peer, peer_parts, crafting_machines);
                if (entity.prototype !== peer.prototype && own_base !== null && peer_base !== null && own_base < peer_base - EPS) {
                    causes.push(`uses ${names.iconLabel(entity.prototype)} instead of ${names.iconLabel(peer.prototype)}`);
                }
                const own_q = qualityOf(entity);
                const peer_q = qualityOf(peer);
                if ((QUALITY_RANK[own_q] ?? 0) < (QUALITY_RANK[peer_q] ?? 0)) {
                    causes.push(`${qualityLabel(own_q)} quality instead of ${qualityLabel(peer_q)}`);
                }
                const mod_cause = speedModuleCause(own_parts, peer_parts);
                if (mod_cause !== null) causes.push(mod_cause);
                const b_cause = beaconSpeedCause(own_parts, peer_parts);
                if (b_cause !== null) causes.push(b_cause);
            }
            parts.push(withCauses(
                `crafting speed ${formatNumberText(entity.row.crafting_speed)}× instead of ${formatNumberText(peer.row.crafting_speed)}×`,
                causes,
            ));
        }
    } else if (entity.kind === 'drill' && peer.kind === 'drill' && entity.row !== null && peer.row !== null) {
        const own_base = baseSpeedOf(entity, own_parts);
        const peer_base = baseSpeedOf(peer, peer_parts);
        const slower_proto = entity.prototype !== peer.prototype && own_base !== null && peer_base !== null && own_base < peer_base - EPS;
        const lower_bonus = entity.row.speed_bonus < peer.row.speed_bonus - EPS;
        if (slower_proto) {
            parts.push(withCauses(
                `mining speed ${formatNumberText(drillMiningSpeed(entity))}/s instead of ${formatNumberText(drillMiningSpeed(peer))}/s`,
                [`uses ${names.iconLabel(entity.prototype)} instead of ${names.iconLabel(peer.prototype)}`],
            ));
        }
        if (lower_bonus) {
            const causes: string[] = [];
            if (isCalculated(entity, facts, 'speed_bonus') && isCalculated(peer, facts, 'speed_bonus')) {
                const mod_cause = speedModuleCause(own_parts, peer_parts);
                if (mod_cause !== null) causes.push(mod_cause);
                const b_cause = beaconSpeedCause(own_parts, peer_parts);
                if (b_cause !== null) causes.push(b_cause);
            }
            parts.push(withCauses(
                `mining speed bonus ${formatNumberText(speedBonusPercent(entity.row.speed_bonus))}% instead of ${formatNumberText(speedBonusPercent(peer.row.speed_bonus))}%`,
                causes,
            ));
        }
    }

    if (entity.row !== null && peer.row !== null && entity.row.productivity < peer.row.productivity - EPS) {
        const causes: string[] = [];
        if (isCalculated(entity, facts, 'productivity') && isCalculated(peer, facts, 'productivity')) {
            const own_base_prod = own_parts?.productivity.base;
            const peer_base_prod = peer_parts?.productivity.base;
            if (entity.prototype !== peer.prototype && own_base_prod !== undefined && peer_base_prod !== undefined && own_base_prod < peer_base_prod - EPS) {
                causes.push(`uses ${names.iconLabel(entity.prototype)} instead of ${names.iconLabel(peer.prototype)}`);
            }
            const mod_cause = prodModuleCause(own_parts, peer_parts);
            if (mod_cause !== null) causes.push(mod_cause);
        }
        parts.push(withCauses(
            `productivity ${formatNumberText(entity.row.productivity)}% instead of ${formatNumberText(peer.row.productivity)}%`,
            causes,
        ));
    }

    return parts.length === 0 ? null : { peer, reason: parts.join(' and ') };
}

/** Formats a highest setpoint rounded down via `highestRoundedRate` with the setpoint item's unit. */
export function highestSetpointText(highest_setpoint: number, fluid = false): string {
    const rounded = highestRoundedRate(highest_setpoint);
    return `${formatNumberText(rounded, { max_decimals: ALL_DECIMALS })}${fluid ? ' fluid/s' : '/s'}`;
}
