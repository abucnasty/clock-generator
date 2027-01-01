import { useMemo } from 'react';
import { useConfigurationState } from '@/features/configuration';
import { useLaneFacts } from '@/hooks/useLaneFacts';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { BeltFormData } from '@/utils/configForm/formData';
import type { FormLaneFacts } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import { beltLaneChangesOf, laneFactsSinceRead } from '../model/laneFactsSinceRead';
import type { BeltEntity } from './beltState';

/**
 * Returns lane facts (including real reader roles, ends, by-products, and drop spacing) and belt row adjusted for
 * lane edits made since the last read (`laneFactsSinceRead`).
 * Uses the active section's `lane_facts` directly, and queries `useLaneFacts` on `whole_rows` only when the belt is outside the chosen section.
 */
export function useBeltLaneFacts(entity: BeltEntity, row: BeltFormData | null): { lane_facts: FormLaneFacts | null; row: BeltFormData | null } {
    const { facts } = useBuildEditor();
    const { config, engine_config, lane_facts } = useConfigurationState();
    const whole_rows = facts.whole_rows;
    const use_whole = entity.row === null && row !== null && whole_rows !== null;

    const whole_config = useMemo(() => {
        if (!use_whole) return engine_config;
        return formDataToConfig({
            ...config,
            machines: whole_rows.machines,
            drills: { configs: whole_rows.drills },
            inserters: whole_rows.inserters,
            belts: whole_rows.belts,
            chests: whole_rows.chests,
            fluid_topology: undefined,
        });
    }, [use_whole, config, engine_config, whole_rows]);

    const { facts: whole_lane_facts } = useLaneFacts(whole_config, use_whole);
    const base_lane_facts = use_whole ? whole_lane_facts : lane_facts;

    return useMemo(() => {
        const lane_rows = row === null ? new Map<number, BeltFormData>() : new Map([[row.id, row]]);
        const corrected = laneFactsSinceRead(
            { lane_facts: base_lane_facts, lane_rows },
            facts.read_state,
            beltLaneChangesOf([entity], facts, () => row),
        );
        return {
            lane_facts: corrected.lane_facts,
            row: row === null ? null : (corrected.lane_rows.get(row.id) ?? row),
        };
    }, [base_lane_facts, entity, facts, row]);
}
