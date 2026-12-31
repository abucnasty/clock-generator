import { useMemo } from 'react';
import type { Config } from 'clock-generator/browser';
import { formLaneFactsOf, laneRolesKeyOf, type FormLaneFacts } from '../utils/laneFacts';
import type { LaneRoleOfLane } from '../worker/types';
import { useDelayedEngineQuery } from './useDelayedEngineQuery';

/**
 * The lanes of the build as the engine reads them, and the roles the worker gave: the roles from the worker (they need the game data), asked again only
 * when a field they come from changes, and the rest from the light entry at once. Until the worker answers for the build
 * as it is, or where it cannot tell (a machine with no recipe yet), each lane's role and end are unknown.
 */
export function useLaneFacts(config: Config, enabled = true): { facts: FormLaneFacts | null; roles: LaneRoleOfLane[] | null } {
    const key = useMemo(() => laneRolesKeyOf(config), [config]);
    const { answer: roles } = useDelayedEngineQuery({ key, delay_ms: 120, enabled, buildQuery: () => ({ kind: 'lane-roles', config }) });
    const facts = useMemo(() => formLaneFactsOf(config, roles), [config, roles]);
    return { facts, roles };
}
