import type { EditorPart } from '../editorPart';
import { beaconReachLayerOf } from '../modules/beaconReachLayer';
import { BEACON_TABS } from '../modules/beaconTabs';
import { BEACON_TOOLS } from '../modules/beaconTools';

/** Modules and beacons: beacon settings tab, Beacons palette tool, and beacon reach layer. */
export const modules_and_beacons: EditorPart = {
    tabs: BEACON_TABS,
    tools: BEACON_TOOLS,
    layers: [{ key: 'beacon-reach', layerOf: beaconReachLayerOf }],
};
