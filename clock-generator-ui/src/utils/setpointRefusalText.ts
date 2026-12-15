import type { SetpointReason } from 'clock-generator/light';
import { itemName, NO_NAMES, recipeName, type GameNames } from './gameNames';

/**
 * The words for a setpoint the engine refuses: the engine sends the code and its data, the page says it. The engine's own
 * message is a technical string for the command line and the log, never shown as it is.
 */
export function setpointRefusalWords(reason: SetpointReason, names: GameNames = NO_NAMES): string {
    if (reason.code === 'not-counted-yet') {
        return `${itemName(names, reason.item)} is not counted yet; choose ${reason.choice === undefined ? 'another item' : itemName(names, reason.choice)}`;
    }
    if (reason.code === "not-an-item-or-fluid") return `${reason.name} is not an item or fluid`;
    return `${recipeName(names, reason.recipe)} has no output a setpoint can count; choose another item`;
}
