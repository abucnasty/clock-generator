import { isItemRef, type ItemRef } from 'clock-generator/light';
import { Box } from '@mui/material';
import Block from '@mui/icons-material/Block';
import { useState } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import { factorioIconPath } from '@/utils/factorioIcon';
import { nameWithId } from '@/utils/gameNames';
import { WithQuality } from './QualityBadge';

interface FactorioIconProps {
    name: string | ItemRef;
    size?: number;
    /** What the picture says; the in-game name by default. Pass "" when the item's name is written next to it, so it is not read out twice. */
    alt?: string;
    /** Shows "Name (id)" on hover. For icons that stand alone and are not inside a Tooltip, which has its own text. */
    titled?: boolean;
    /** The name is a recipe's: some, like filling a barrel, have a picture apart from the item of that name */
    recipe?: boolean;
    /** For ItemIcon: add the quality pip to the sprite or fallback. */
    with_quality?: boolean;
    /** Shown in place of the picture when the item has no icon; nothing by default */
    fallback?: React.ReactNode;
}

/**
 * Displays a Factorio icon if available in public/icons folder.
 * Shows `fallback` (nothing by default) if the icon doesn't exist.
 */
export function FactorioIcon({ name, size = 24, alt, titled = false, recipe = false, with_quality = false, fallback = null }: FactorioIconProps) {
    const { iconLabel, itemLabel, recipeLabel } = useGameNames();
    const label = recipe ? recipeLabel(name) : isItemRef(name) ? itemLabel(name) : iconLabel(name);
    // the path of the picture that failed to load
    const [failed_path, setFailedPath] = useState<string | null>(null);
    // Normalize the name to match icon file naming convention
    const prototype = isItemRef(name) ? name.name : name;
    const icon_name = prototype.toLowerCase().replace(/_/g, '-');
    // No item is a blocking marker. Render it inline so every picker can show it without a game sprite.
    if (icon_name === 'no-item') {
        return <Block titleAccess={alt === '' ? undefined : titled ? nameWithId(label, prototype) : alt ?? label}
            aria-hidden={alt === '' ? true : undefined} sx={{ width: size, height: size, flexShrink: 0 }} />;
    }
    const icon_path = factorioIconPath(prototype, recipe);
    const quality = with_quality && isItemRef(name) && name.quality !== 'normal' ? name.quality : undefined;
    if (icon_path === null || failed_path === icon_path) {
        if (quality === undefined) return <>{fallback}</>;
        return <WithQuality size={size} quality={quality}>
            <Box component="span" role={alt === '' ? undefined : 'img'} aria-label={alt === '' ? undefined : alt ?? label}
                title={titled ? nameWithId(label, prototype) : undefined}>{fallback}</Box>
        </WithQuality>;
    }

    const sprite = (
        <Box
            component="img"
            // a new element for a new picture: one that failed to load hid itself, and the next one must show
            key={icon_path}
            src={icon_path}
            alt={alt ?? label}
            title={titled ? nameWithId(label, prototype) : undefined}
            sx={{
                width: size,
                height: size,
                objectFit: 'contain',
                imageRendering: 'pixelated', // Crisp pixel art scaling
            }}
            onError={() => setFailedPath(icon_path)}
        />
    );
    return with_quality && isItemRef(name)
        ? <WithQuality size={size} quality={quality}>{sprite}</WithQuality>
        : sprite;
}

/** The item's icon with a pip for its quality, and the full item name as its alt text. */
export function ItemIcon({ item, ...icon }: Omit<FactorioIconProps, 'name' | 'with_quality'> & { item: ItemRef; size: number }) {
    return <FactorioIcon {...icon} name={item} with_quality />;
}
