import { isItemRef, type ItemRef } from "clock-generator/light";
import { Box } from '@mui/material';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { useGameNames } from '../hooks/useGameNames';
import { nameWithId } from '../utils/gameNames';

interface GameNameProps {
    id: string | ItemRef;
    /** Whether the id is an item (fluids and entities too) or a recipe */
    kind?: 'item' | 'recipe' | 'icon';
    /** The adjacent icon shows quality. Keep the full name on hover and for screen readers. */
    withQualityPip?: boolean;
}

/** The in-game name of an id, with the name and id in the hover title */
export function GameName({ id, kind = 'item', withQualityPip = false }: GameNameProps) {
    const { itemLabel, recipeLabel, iconLabel } = useGameNames();
    const name = isItemRef(id) ? id.name : id;
    const label = kind === 'item' ? itemLabel(id) : kind === 'recipe' ? recipeLabel(name) : iconLabel(name);
    const plain = withQualityPip && kind === 'item' ? itemLabel(name) : label;
    return <span title={nameWithId(label, name)}>{plain === label ? label : <>
        <span aria-hidden>{plain}</span><Box component="span" sx={VISUALLY_HIDDEN}>{label}</Box>
    </>}</span>;
}
