import { sameItem, sameRecipe } from 'clock-generator/light';
import { speedBonusPercent } from '@/utils/drillsSection';
import { craftingMachineOf, qualityLabel } from '@/utils/machinePrototype';
import { formatNumberText, ALL_DECIMALS } from '@/utils/numberText';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import { countOf } from '@/utils/undoSnapshot';
import type { CraftingMachineData } from '@/worker/types';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';

type Producer = EntityOf<'machine' | 'drill'>;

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

function moduleInfoOf(entity: Producer, facts: BuildFacts): {
    count: number;
    signature: string;
    effect: number | null;
} {
    const parts = facts.speedPartsOf(entity);
    const own = parts?.own_modules;
    const speed_mod = parts?.speed?.modules ?? parts?.speed_bonus?.modules ?? null;
    const prod_mod = parts === null
        ? null
        : (parts.productivity.own_modules ?? (parts.productivity.beacons !== undefined
            ? parts.productivity.modules - parts.productivity.beacons
            : null));
    const effect = speed_mod !== null
        ? (1 + speed_mod / 100) * (1 + (prod_mod ?? 0) / 100)
        : null;

    if (own !== undefined) {
        const count = own.reduce((sum, entry) => sum + entry.count, 0);
        const signature = [...own]
            .sort((a, b) => a.item.name.localeCompare(b.item.name) || a.item.quality.localeCompare(b.item.quality))
            .map(entry => `${entry.count}x${entry.item.name}:${entry.item.quality}`)
            .join(',');
        return { count, signature, effect };
    }
    const stated = (entity.stated.modules ?? []).filter((slot): slot is NonNullable<typeof slot> => slot !== null);
    const counts = new Map<string, number>();
    for (const mod of stated) {
        const key = `${mod.name}:${mod.quality}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const signature = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${n}x${k}`).join(',');
    return { count: stated.length, signature, effect };
}

function beaconInfoOf(entity: Producer, facts: BuildFacts): {
    count: number;
    speed_bonus: number | null;
    effect: number | null;
} {
    const parts = facts.speedPartsOf(entity);
    const count = parts?.beacon_prototypes !== undefined
        ? parts.beacon_prototypes.reduce((sum, entry) => sum + entry.count, 0)
        : (parts?.beacons ?? (facts.reached_by.get(entity.entity_number)?.length ?? 0));
    const speed_bonus = parts?.speed?.beacons ?? parts?.speed_bonus?.beacons ?? null;
    const prod_bonus = parts?.productivity.beacons ?? 0;
    const effect = speed_bonus !== null
        ? (1 + speed_bonus / 100) * (1 + prod_bonus / 100)
        : null;
    return { count, speed_bonus, effect };
}

function baseSpeedOf(entity: Producer, facts: BuildFacts, crafting_machines?: CraftingMachineData): number | null {
    if (entity.kind === 'drill') return DRILL_BASE_SPEED[entity.prototype] ?? null;
    const from_parts = facts.speedPartsOf(entity)?.speed?.base_speed;
    if (from_parts !== undefined) return from_parts;
    return crafting_machines === undefined ? null : (craftingMachineOf(crafting_machines, entity.prototype)?.crafting_speed ?? null);
}

function qualityOf(entity: Producer): string {
    return (entity.kind === 'machine' ? entity.row?.quality : entity.quality) ?? 'normal';
}

function machineEffectiveRate(entity: EntityOf<'machine'>): number {
    if (entity.row === null) return 0;
    return entity.row.crafting_speed * (1 + entity.row.productivity / 100);
}

function drillEffectiveRate(entity: EntityOf<'drill'>): number {
    if (entity.row === null) return 0;
    const base = DRILL_BASE_SPEED[entity.prototype] ?? 1;
    return base * (1 + entity.row.speed_bonus) * (1 + entity.row.productivity / 100);
}

/** Picks one deterministic peer: most common faster config, breaking ties by fastest rate then lowest id. */
function pickRepresentativePeer<T extends Producer>(peers: readonly T[], facts: BuildFacts, rateOf: (entity: T) => number): T {
    const by_sig = new Map<string, { peer: T; count: number; rate: number }>();
    const orderOf = (entity: T) => entity.id ?? entity.entity_number;
    for (const peer of peers) {
        const mods = moduleInfoOf(peer, facts);
        const beacons = beaconInfoOf(peer, facts);
        const rate = rateOf(peer);
        const sig = `${peer.prototype}|${qualityOf(peer)}|${mods.signature}|${beacons.count}|${rate.toPrecision(8)}`;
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
 * Picks one unmarked faster peer (from the same limiting pool if one exists) and returns only the differences
 * that make `entity` slower than that peer. Differences in `entity`'s favour are never named.
 * Falls back to crafting speed (or mining speed / productivity) when none of type/quality/modules/beacons explains it.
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
            && machineEffectiveRate(other) > own_rate * (1 + 1e-9),
        );
        if (unmarked_faster.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : unmarked_faster.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : unmarked_faster, facts, machineEffectiveRate);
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
            && drillEffectiveRate(other) > own_rate * (1 + 1e-9),
        );
        if (unmarked_faster.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : unmarked_faster.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : unmarked_faster, facts, drillEffectiveRate);
    }

    const reasons: string[] = [];

    // 1. Prototype with lower base speed only
    if (entity.prototype !== peer.prototype) {
        const own_base = baseSpeedOf(entity, facts, crafting_machines);
        const peer_base = baseSpeedOf(peer, facts, crafting_machines);
        if (own_base !== null && peer_base !== null && own_base < peer_base - 1e-9) {
            reasons.push(`uses ${names.iconLabel(entity.prototype)} instead of ${names.iconLabel(peer.prototype)}`);
        }
    }

    // 2. Strictly lower quality only (higher quality is in entity's favour and never named)
    const own_quality = qualityOf(entity);
    const peer_quality = qualityOf(peer);
    if ((QUALITY_RANK[own_quality] ?? 0) < (QUALITY_RANK[peer_quality] ?? 0)) {
        reasons.push(`${qualityLabel(own_quality)} quality instead of ${qualityLabel(peer_quality)}`);
    }

    // 3. Fewer or slower modules only
    const own_mods = moduleInfoOf(entity, facts);
    const peer_mods = moduleInfoOf(peer, facts);
    const mods_slower = own_mods.effect !== null && peer_mods.effect !== null
        ? own_mods.effect < peer_mods.effect - 1e-9
        : own_mods.count < peer_mods.count;
    if (mods_slower) {
        if (own_mods.count < peer_mods.count) {
            reasons.push(own_mods.count === 0
                ? `no modules instead of ${peer_mods.count}`
                : `${countOf(own_mods.count, 'module', 'modules')} instead of ${peer_mods.count}`);
        } else {
            reasons.push('slower modules');
        }
    }

    // 4. Fewer or weaker beacons only
    const own_beacons = beaconInfoOf(entity, facts);
    const peer_beacons = beaconInfoOf(peer, facts);
    const beacons_slower = own_beacons.effect !== null && peer_beacons.effect !== null
        ? own_beacons.effect < peer_beacons.effect - 1e-9
        : own_beacons.count < peer_beacons.count;
    if (beacons_slower) {
        if (own_beacons.count < peer_beacons.count) {
            reasons.push(own_beacons.count === 0
                ? `no beacons instead of ${peer_beacons.count}`
                : `reached by ${countOf(own_beacons.count, 'beacon', 'beacons')} instead of ${peer_beacons.count}`);
        } else {
            reasons.push('weaker beacons');
        }
    }

    if (reasons.length > 0) return { peer, reason: reasons.join(', ') };

    // 5. Fallback to crafting speed / mining speed bonus / productivity
    if (entity.kind === 'machine' && peer.kind === 'machine' && entity.row !== null && peer.row !== null) {
        if (entity.row.crafting_speed < peer.row.crafting_speed * (1 - 1e-9)) {
            return { peer, reason: `crafting speed ${formatNumberText(entity.row.crafting_speed)}× instead of ${formatNumberText(peer.row.crafting_speed)}×` };
        }
        if (entity.row.productivity < peer.row.productivity - 1e-9) {
            return { peer, reason: `productivity ${formatNumberText(entity.row.productivity)}% instead of ${formatNumberText(peer.row.productivity)}%` };
        }
    } else if (entity.kind === 'drill' && peer.kind === 'drill' && entity.row !== null && peer.row !== null) {
        if (entity.row.speed_bonus < peer.row.speed_bonus - 1e-9) {
            return { peer, reason: `mining speed bonus ${formatNumberText(speedBonusPercent(entity.row.speed_bonus))}% instead of ${formatNumberText(speedBonusPercent(peer.row.speed_bonus))}%` };
        }
        if (entity.row.productivity < peer.row.productivity - 1e-9) {
            return { peer, reason: `productivity ${formatNumberText(entity.row.productivity)}% instead of ${formatNumberText(peer.row.productivity)}%` };
        }
    }
    return null;
}

/** Formats a highest setpoint rounded down via `highestRoundedRate` with the setpoint item's unit. */
export function highestSetpointText(highest_setpoint: number, fluid = false): string {
    const rounded = highestRoundedRate(highest_setpoint);
    return `${formatNumberText(rounded, { max_decimals: ALL_DECIMALS })}${fluid ? ' fluid/s' : '/s'}`;
}
