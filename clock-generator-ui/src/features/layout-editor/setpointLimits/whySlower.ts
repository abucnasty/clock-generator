import { sameItem, sameRecipe } from 'clock-generator/light';
import { formatNumberText, ALL_DECIMALS } from '@/utils/numberText';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import type { EditorEntity, EntityOf } from '../model/entities';

type Producer = EntityOf<'machine' | 'drill'>;

export interface PeerComparison {
    readonly peer: Producer;
    readonly reason: string;
}

export interface PeerCompareOptions {
    readonly marked: ReadonlySet<number>;
    readonly pool_peers?: ReadonlySet<number>;
}

/** Base mining speeds (items/s at 0% bonus, mining time 1) for Factorio mining drills. */
const DRILL_BASE_SPEED: Readonly<Record<string, number>> = {
    'burner-mining-drill': 0.25,
    'electric-mining-drill': 0.5,
    'big-mining-drill': 2.5,
};

const EPS = 1e-9;

function speedOf(entity: Producer): number | null {
    if (entity.row === null) return null;
    if (entity.kind === 'machine') return entity.row.crafting_speed;
    const base = DRILL_BASE_SPEED[entity.prototype];
    return base === undefined ? null : base * (1 + entity.row.speed_bonus);
}

function effectiveRateOf(entity: Producer): number | null {
    if (entity.row === null) return null;
    const speed = speedOf(entity);
    return speed === null ? null : speed * (1 + entity.row.productivity / 100);
}

/** Formats two distinct numbers with the same `max_decimals` (starting at 2), widening until their text differs. */
function formatDistinctPair(low: number, high: number): readonly [string, string] | null {
    for (let max_decimals = 2; max_decimals <= 12; max_decimals++) {
        const a = formatNumberText(low, { max_decimals });
        const b = formatNumberText(high, { max_decimals });
        if (a !== b) return [a, b];
    }
    const a = formatNumberText(low, { max_decimals: ALL_DECIMALS });
    const b = formatNumberText(high, { max_decimals: ALL_DECIMALS });
    return a === b ? null : [a, b];
}

/** Picks one deterministic peer: most common faster config, breaking ties by fastest key rate then lowest id. */
function pickRepresentativePeer<T extends Producer>(peers: readonly T[], rateOf: (entity: T) => number): T {
    const by_sig = new Map<string, { peer: T; count: number; rate: number }>();
    const orderOf = (entity: T) => entity.id ?? entity.entity_number;
    for (const peer of peers) {
        const rate = rateOf(peer);
        const speed = speedOf(peer);
        const prod = peer.row?.productivity ?? 0;
        const sig = `${speed === null ? 'unknown' : speed.toPrecision(8)}|${prod.toPrecision(8)}`;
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
 * Picks one unmarked faster peer (from the same limiting pool if one exists) and names each factor of
 * `rate = speed × (1 + productivity)` that is strictly lower than at that peer, as total numbers.
 * A drill with an unknown prototype compares productivity only.
 */
export function whySlowerThanPeers(
    entity: Producer,
    entities: readonly EditorEntity[],
    options: PeerCompareOptions = { marked: new Set() },
): PeerComparison | null {
    if (entity.row === null) return null;
    const { marked, pool_peers } = options;

    const own_speed = speedOf(entity);
    const own_prod = entity.row.productivity;
    const own_rate = effectiveRateOf(entity);

    const sameGroup = (other: EditorEntity): other is Producer => {
        if (other.entity_number === entity.entity_number || marked.has(other.entity_number) || other.row === null) return false;
        if (entity.kind === 'machine') {
            return other.kind === 'machine'
                && entity.row !== null && entity.row.recipe !== null
                && other.row.recipe !== null && sameRecipe(other.row.recipe, entity.row.recipe);
        }
        return other.kind === 'drill'
            && entity.row !== null && entity.row.mined_item_name !== undefined
            && other.row.mined_item_name !== undefined && sameItem(other.row.mined_item_name, entity.row.mined_item_name);
    };

    let peer: Producer;
    if (own_rate !== null) {
        const faster = entities.filter((other): other is Producer => {
            if (!sameGroup(other)) return false;
            const other_rate = effectiveRateOf(other);
            return other_rate !== null && other_rate > own_rate * (1 + EPS);
        });
        if (faster.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : faster.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : faster, other => effectiveRateOf(other)!);
    } else {
        // Unknown drill base speed: compare productivity only
        const higher_prod = entities.filter((other): other is Producer =>
            sameGroup(other) && other.row !== null && other.row.productivity > own_prod + EPS,
        );
        if (higher_prod.length === 0) return null;
        const in_pool = pool_peers === undefined ? [] : higher_prod.filter(other => pool_peers.has(other.entity_number));
        peer = pickRepresentativePeer(in_pool.length > 0 ? in_pool : higher_prod, other => other.row!.productivity);
    }

    const parts: string[] = [];
    const peer_speed = speedOf(peer);
    if (own_speed !== null && peer_speed !== null && own_speed < peer_speed * (1 - EPS)) {
        const pair = formatDistinctPair(own_speed, peer_speed);
        if (pair !== null) {
            parts.push(entity.kind === 'machine'
                ? `crafting speed ${pair[0]}× instead of ${pair[1]}×`
                : `mining speed ${pair[0]}/s instead of ${pair[1]}/s`);
        }
    }
    const peer_prod = peer.row!.productivity;
    if (own_prod < peer_prod - EPS) {
        const pair = formatDistinctPair(own_prod, peer_prod);
        if (pair !== null) parts.push(`productivity ${pair[0]}% instead of ${pair[1]}%`);
    }

    return parts.length === 0 ? null : { peer, reason: parts.join(' and ') };
}

/** Formats a highest setpoint rounded down via `highestRoundedRate` with the setpoint item's unit. */
export function highestSetpointText(highest_setpoint: number, fluid = false): string {
    const rounded = highestRoundedRate(highest_setpoint);
    return `${formatNumberText(rounded, { max_decimals: ALL_DECIMALS })}${fluid ? ' fluid/s' : '/s'}`;
}
