import { Box } from '@mui/material';
import { Block } from '@mui/icons-material';
import { useState } from 'react';
import { parseItemKey } from 'clock-generator/light';
import recipePictures from '../data/recipePictures.json';
import { useGameNames } from '../hooks/useGameNames';
import { nameWithId } from '../utils/gameNames';

interface FactorioIconProps {
    name: string;
    size?: number;
    /** What the picture says; the in-game name by default. Pass "" when the item's name is written next to it, so it is not read out twice. */
    alt?: string;
    /** Shows "Name (id)" on hover. For icons that stand alone and are not inside a Tooltip, which has its own text. */
    titled?: boolean;
    /** The name is a recipe's: some, like filling a barrel, have a picture apart from the item of that name */
    recipe?: boolean;
    /** Shown in place of the picture when the item has no icon; nothing by default */
    fallback?: React.ReactNode;
}

/** The recipes the game draws apart from the item of their name: public/icons has <name>-recipe.png for each */
const OWN_PICTURE = new Set(recipePictures);

/**
 * Displays a Factorio icon if available in public/icons folder.
 * Shows `fallback` (nothing by default) if the icon doesn't exist.
 */
export function FactorioIcon({ name, size = 24, alt, titled = false, recipe = false, fallback = null }: FactorioIconProps) {
    const { iconLabel } = useGameNames();
    const label = iconLabel(name);
    // the path of the picture that failed to load
    const [failedPath, setFailedPath] = useState<string | null>(null);
    // Normalize the name to match icon file naming convention
    const prototype = parseItemKey(name)?.name ?? name;
    const iconName = prototype.toLowerCase().replace(/_/g, '-');
    const iconPath = `/icons/${recipe && OWN_PICTURE.has(iconName) ? `${iconName}-recipe` : iconName}.png`;
    // No item is a blocking marker. Render it inline so every picker can show it without a game sprite.
    if (iconName === 'no-item') {
        return <Block titleAccess={alt === '' ? undefined : titled ? nameWithId(label, name) : alt ?? label}
            aria-hidden={alt === '' ? true : undefined} sx={{ width: size, height: size, flexShrink: 0 }} />;
    }
    if (failedPath === iconPath) return <>{fallback}</>;

    return (
        <Box
            component="img"
            // a new element for a new picture: one that failed to load hid itself, and the next one must show
            key={iconPath}
            src={iconPath}
            alt={alt ?? label}
            title={titled ? nameWithId(label, name) : undefined}
            sx={{
                width: size,
                height: size,
                objectFit: 'contain',
                imageRendering: 'pixelated', // Crisp pixel art scaling
            }}
            onError={() => setFailedPath(iconPath)}
        />
    );
}
