import { useMemo } from 'react';
import { useConfigurationState } from '@/features/configuration';
import { useLaneFacts } from '@/hooks/useLaneFacts';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { BeltFormData } from '@/utils/configForm/formData';
import type { FormLaneFacts } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import type { BeltEntity } from './beltState';

/**
 * Returns lane facts (including real reader roles, ends, by-products, and drop spacing) for a belt.
 * Uses the active section's `lane_facts` directly, and queries `useLaneFacts` on `whole_rows` only when the belt is outside the chosen section.
 */
export function useBeltLaneFacts(entity: BeltEntity, row: BeltFormData | null): FormLaneFacts | null {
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
    return use_whole ? whole_lane_facts : lane_facts;
}
