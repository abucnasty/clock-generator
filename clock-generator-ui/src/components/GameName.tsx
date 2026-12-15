import { isItemRef, type ItemRef } from "clock-generator/light";
import { useGameNames } from '../hooks/useGameNames';
import { nameWithId } from '../utils/gameNames';

interface GameNameProps {
    id: string | ItemRef;
    /** Whether the id is an item (fluids and entities too) or a recipe */
    kind?: 'item' | 'recipe' | 'icon';
}

/** The in-game name of an id, with the name and id in the hover title */
export function GameName({ id, kind = 'item' }: GameNameProps) {
    const { itemLabel, recipeLabel, iconLabel } = useGameNames();
    const name = isItemRef(id) ? id.name : id;
    const label = kind === 'item' ? itemLabel(id) : kind === 'recipe' ? recipeLabel(name) : iconLabel(name);
    return <span title={nameWithId(label, name)}>{label}</span>;
}
