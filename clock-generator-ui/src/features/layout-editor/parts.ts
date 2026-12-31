import type { EditorPart } from './editorPart';
import { frame_part } from './framePart';
import { belt_settings } from './slots/beltSettings';
import { belt_tools } from './slots/beltTools';
import { container_settings } from './slots/containerSettings';
import { sections } from './slots/sections';
import { inserter_settings } from './slots/inserterSettings';
import { keyboard } from './slots/keyboard';
import { machine_settings } from './slots/machineSettings';
import { modules_and_beacons } from './slots/modulesAndBeacons';
import { picture_layers } from './slots/pictureLayers';
import { place_and_move } from './slots/placeAndMove';
import { questions } from './slots/questions';
import { setpoint_limits } from './slots/setpointLimits';
import { tables } from './slots/tables';

/** The parts of the Layout view, in the order in which their entries are shown. A new part fills one of these files. */
export const EDITOR_PARTS: readonly EditorPart[] = [
    frame_part,
    machine_settings, modules_and_beacons, inserter_settings, belt_settings, container_settings,
    place_and_move, belt_tools, sections,
    questions, setpoint_limits, tables, picture_layers, keyboard,
];
