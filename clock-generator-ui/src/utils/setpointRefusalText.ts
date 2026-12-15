import type { SetpointReason } from 'clock-generator/light';
import { itemName, NO_NAMES, recipeName, type GameNames } from './gameNames';
import { nameInSentence } from './entityLabel';

/**
 * The words for a setpoint the engine refuses: the engine sends the code and its data, the page says it. The engine's own
 * message is a technical string for the command line and the log, never shown as it is.
 */
export function setpointRefusalWords(reason: SetpointReason, names: GameNames = NO_NAMES): string {
    if (reason.code === 'not-counted-yet') {
        return `${itemName(names, reason.item)} is not counted yet; choose ${reason.choice === undefined ? 'another item' : itemName(names, reason.choice)}`;
    }
    if (reason.code === "not-an-item-or-fluid") return `${reason.name} is not an item or fluid`;
    if (reason.code === 'unsupported-fluid-recipe') {
        return `The simulator can’t run ${nameInSentence(recipeName(names, reason.recipe))} yet. Leave its section out.`;
    }
    if (reason.code === 'unsupported-fluid-output') {
        const recipe = recipeName(names, reason.recipe);
        const fluid = nameInSentence(itemName(names, reason.item));
        return `${recipe} uses fluid inputs. This recipe’s ${fluid} can’t be counted yet. Leave its section out.`;
    }
    return `${recipeName(names, reason.recipe)} has no output a setpoint can count; choose another item`;
}
