import { sameItem, sameRecipe } from 'clock-generator/light';
import { speedBonusPercent } from '@/utils/drillsSection';
import { qualityLabel } from '@/utils/machinePrototype';
import { formatNumberText, ALL_DECIMALS } from '@/utils/numberText';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import { countOf } from '@/utils/undoSnapshot';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';

type Producer = EntityOf<'machine' | 'drill'>;

interface NameLookup {
    readonly iconLabel: (name: string) => string;
}

const DRILL_BASE_SPEED: Readonly<Record<string, number>> = {
    'burner-mining-drill': 0.25,
    'electric-mining-drill': 0.5,
    'big-mining-drill': 2.5,
};

function moduleInfoOf(entity: Producer, facts: BuildFacts): { count: number; signature: string } {
    const own = facts.speedPartsOf(entity)?.own_modules;
    if (own !== undefined) {
        const count = own.reduce((sum, entry) => sum + entry.count, 0);
        const signature = [...own]
            .sort((a, b) => a.item.name.localeCompare(b.item.name) || a.item.quality.localeCompare(b.item.quality))
            .map(entry => `${entry.count}x${entry.item.name}:${entry.item.quality}`)
            .join(',');
        return { count, signature };
    }
    const stated = (entity.stated.modules ?? []).filter((slot): slot is NonNullable<typeof slot> => slot !== null);
    const counts = new Map<string, number>();
    for (const mod of stated) {
        const key = `${mod.name}:${mod.quality}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const signature = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${n}x${k}`).join(',');
    return { count: stated.length, signature };
}

function beaconInfoOf(entity: Producer, facts: BuildFacts): { count: number; speed_bonus: number | null } {
    const parts = facts.speedPartsOf(entity);
    const count = parts?.beacon_prototypes !== undefined
        ? parts.beacon_prototypes.reduce((sum, entry) => sum + entry.count, 0)
        : (facts.reached_by.get(entity.entity_number)?.length ?? 0);
    const speed_bonus = parts?.speed?.beacons ?? parts?.speed_bonus?.beacons ?? null;
    return { count, speed_bonus };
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

/** Picks the most common faster peer (or the fastest on tie) so the comparison matches the rest of the build. */
function representativePeer<T extends Producer>(peers: readonly T[], facts: BuildFacts, rateOf: (entity: T) => number): T {
    const by_sig = new Map<string, { peer: T; count: number; rate: number }>();
    for (const peer of peers) {
        const mods = moduleInfoOf(peer, facts);
        const beacons = beaconInfoOf(peer, facts);
        const rate = rateOf(peer);
        const sig = `${peer.prototype}|${peer.quality ?? 'normal'}|${mods.signature}|${beacons.count}|${rate.toPrecision(8)}`;
        const existing = by_sig.get(sig);
        if (existing) existing.count += 1;
        else by_sig.set(sig, { peer, count: 1, rate });
    }
    let best: { peer: T; count: number; rate: number } | null = null;
    for (const entry of by_sig.values()) {
        if (best === null || entry.count > best.count || (entry.count === best.count && entry.rate > best.rate)) {
            best = entry;
        }
    }
    return best!.peer;
}

/**
 * Plain-language reason why a marked machine or drill is slower than faster peers with the same recipe or resource.
 * Checks type, quality, modules and beacons first, falling back to crafting speed (or mining speed / productivity).
 * Returns null when no faster peer exists.
 */
export function whySlowerThanPeers(
    entity: Producer,
    entities: readonly EditorEntity[],
    facts: BuildFacts,
    names: NameLookup,
): string | null {
    if (entity.row === null) return null;

    let peer: Producer;
    if (entity.kind === 'machine') {
        const own_rate = machineEffectiveRate(entity);
        const faster = entities.filter((other): other is EntityOf<'machine'> =>
            other.kind === 'machine'
            && other.entity_number !== entity.entity_number
            && other.row !== null
            && entity.row !== null
            && other.row.recipe !== null
            && entity.row.recipe !== null
            && sameRecipe(other.row.recipe, entity.row.recipe)
            && machineEffectiveRate(other) > own_rate * (1 + 1e-9),
        );
        if (faster.length === 0) return null;
        peer = representativePeer(faster, facts, machineEffectiveRate);
    } else {
        const own_rate = drillEffectiveRate(entity);
        const faster = entities.filter((other): other is EntityOf<'drill'> =>
            other.kind === 'drill'
            && other.entity_number !== entity.entity_number
            && other.row !== null
            && entity.row !== null
            && other.row.mined_item_name !== undefined
            && entity.row.mined_item_name !== undefined
            && sameItem(other.row.mined_item_name, entity.row.mined_item_name)
            && drillEffectiveRate(other) > own_rate * (1 + 1e-9),
        );
        if (faster.length === 0) return null;
        peer = representativePeer(faster, facts, drillEffectiveRate);
    }

    const reasons: string[] = [];
    if (entity.prototype !== peer.prototype) {
        reasons.push(`uses ${names.iconLabel(entity.prototype)} instead of ${names.iconLabel(peer.prototype)}`);
    }
    const qualityOf = (e: Producer): string => (e.kind === 'machine' ? e.row?.quality : e.quality) ?? 'normal';
    const own_quality = qualityOf(entity);
    const peer_quality = qualityOf(peer);
    if (own_quality !== peer_quality) {
        reasons.push(`${qualityLabel(own_quality)} quality instead of ${qualityLabel(peer_quality)}`);
    }
    const own_mods = moduleInfoOf(entity, facts);
    const peer_mods = moduleInfoOf(peer, facts);
    if (own_mods.count < peer_mods.count) {
        reasons.push(own_mods.count === 0
            ? `no modules instead of ${peer_mods.count}`
            : `${countOf(own_mods.count, 'module', 'modules')} instead of ${peer_mods.count}`);
    } else if (own_mods.signature !== peer_mods.signature) {
        reasons.push('different modules');
    }
    const own_beacons = beaconInfoOf(entity, facts);
    const peer_beacons = beaconInfoOf(peer, facts);
    if (own_beacons.count < peer_beacons.count) {
        reasons.push(`reached by ${countOf(own_beacons.count, 'beacon', 'beacons')} instead of ${peer_beacons.count}`);
    } else if (own_beacons.speed_bonus !== null && peer_beacons.speed_bonus !== null && own_beacons.speed_bonus < peer_beacons.speed_bonus - 1e-9) {
        reasons.push('lower beacon speed bonus');
    }

    if (reasons.length > 0) return reasons.join(', ');

    if (entity.kind === 'machine' && peer.kind === 'machine' && entity.row !== null && peer.row !== null) {
        if (entity.row.crafting_speed < peer.row.crafting_speed * (1 - 1e-9)) {
            return `crafting speed is ${formatNumberText(entity.row.crafting_speed)}× instead of ${formatNumberText(peer.row.crafting_speed)}×`;
        }
        if (entity.row.productivity < peer.row.productivity - 1e-9) {
            return `productivity is ${formatNumberText(entity.row.productivity)}% instead of ${formatNumberText(peer.row.productivity)}%`;
        }
    } else if (entity.kind === 'drill' && peer.kind === 'drill' && entity.row !== null && peer.row !== null) {
        if (entity.row.speed_bonus < peer.row.speed_bonus - 1e-9) {
            return `mining speed bonus is ${formatNumberText(speedBonusPercent(entity.row.speed_bonus))}% instead of ${formatNumberText(speedBonusPercent(peer.row.speed_bonus))}%`;
        }
        if (entity.row.productivity < peer.row.productivity - 1e-9) {
            return `productivity is ${formatNumberText(entity.row.productivity)}% instead of ${formatNumberText(peer.row.productivity)}%`;
        }
    }
    return null;
}

/** Formats a highest setpoint rounded down via `highestRoundedRate` with the setpoint item's unit. */
export function highestSetpointText(highest_setpoint: number, fluid = false): string {
    const rounded = highestRoundedRate(highest_setpoint);
    return `${formatNumberText(rounded, { max_decimals: ALL_DECIMALS })}${fluid ? ' fluid/s' : '/s'}`;
}
