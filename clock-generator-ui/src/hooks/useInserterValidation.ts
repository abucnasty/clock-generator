import { useEffect, useMemo, useRef, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { askEngine } from '../worker/engineClient';
import type { LiveCoverage } from '../worker/types';

/**
 * Only routes, carried items, recipes and fuel can change connection coverage; an inserter's kind and filter mode can put
 * it out of scope; a lane's and an inserter's stack size can put a belt pickup outside its calibration; the target,
 * productivity, a belt's type and a drop's lane change what a lane is asked for against what it carries; the sharing of a
 * lane changes the notes on what the copies share and on their drop spacing; a machine's
 * prototype, against its recipe, is warned about. A buffer chest's prototype and slots decide whether a belt pickup may drop
 * into it.
 */
function coverageKey(config: Config): string {
    return JSON.stringify({
        target: config.setpoint,
        machines: config.machines.map(({ id, recipe, fuel, productivity, prototype, result_target }) => [id, recipe, fuel, productivity, prototype,
            result_target?.type ?? null, result_target?.id ?? null]),
        belts: config.belts.map(({ id, type, lanes }) => [id, type, lanes.map(lane => [lane.ingredient, lane.stack_size, lane.lane_end?.kind, lane.sharing ?? null,
            'consumption_per_second' in lane ? lane.consumption_per_second : null])]),
        chests: config.chests?.map(chest => [chest.id, chest.type, 'quality' in chest ? chest.quality ?? null : null, chest.type === 'buffer-chest' ? [chest.item_filter, chest.prototype ?? null, chest.storage_size]
            : chest.type === 'infinity-chest' ? [chest.remove_unfiltered_items ?? false, ...chest.item_filter.map(filter => [filter.item_name, filter.request_count > 0])]
                : [chest.contents ?? [], 'slot_filters' in chest ? chest.slot_filters ?? [] : [], chest.type === 'rocket-silo' ? chest.recipe_quality ?? 'normal' : null]]),
        inserters: config.inserters.map(({ id, source, sink, filters, filter_mode, prototype, quality, stack_size }) =>
            [id, source.type, source.id, sink.type, sink.id, sink.type === 'belt' ? (sink.drop === undefined ? null : sink.drop.lane ?? 0) : null,
                filters, filter_mode, prototype, quality, stack_size,
                source.type === 'belt' ? [source.pickup_layout, source.pickup_length, source.near_lane, source.pickup_lane_lines,
                    source.front_end_supply, source.pickup_capture] : null]),
        drills: config.drills?.configs.map(({ target, mined_item_name }) => [target.type, target.id, mined_item_name]),
    });
}

/** Check connections after edits settle; never display results belonging to different routes/settings. */
export function useInserterValidation(
    config: Config,
    is_initialized: boolean,
): LiveCoverage | null {
    const key = useMemo(() => coverageKey(config), [config]);
    const latest_config = useRef(config);
    const [result, setResult] = useState<{ key: string; coverage: LiveCoverage } | null>(null);
    useEffect(() => { latest_config.current = config; }, [config]);

    useEffect(() => {
        if (!is_initialized) return;
        let current = true;
        const timer = setTimeout(() => {
            askEngine({ kind: 'inserter-coverage', config: latest_config.current }).then(
                found => {
                    if (current) setResult(previous => previous?.key === key && JSON.stringify(previous.coverage) === JSON.stringify(found) ? previous : { key, coverage: found });
                },
                error => { if (current) console.error('Failed to check inserter coverage:', error); },
            );
        }, 200);
        return () => { current = false; clearTimeout(timer); };
    }, [is_initialized, key]);

    return result?.key === key ? result.coverage : null;
}
