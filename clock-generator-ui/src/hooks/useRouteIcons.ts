import { useMemo, useRef, useState } from 'react';
import { factorioIconPath } from '../utils/factorioIcon';

/** One arm for each inserter type (rows) and direction (columns): `paintInserter` says which is where */
const ARMS = '/images/inserter-arms.webp';

/**
 * The pictures the canvas draws, loaded once each when they are first asked for: each gives a picture once it has loaded and
 * null before (or where there is none). A picture that loads changes the returned object, so the canvas paints again with it.
 */
export function useRouteIcons() {
    const [version, setVersion] = useState(0);
    const pictures = useRef(new Map<string, HTMLImageElement | null>());
    return useMemo(() => {
        const loaded = (key: string, pathOf: () => string | null): CanvasImageSource | null => {
            if (!pictures.current.has(key)) {
                const path = typeof Image === 'undefined' ? null : pathOf();
                if (path === null) pictures.current.set(key, null);
                else {
                    const picture = new Image();
                    picture.onload = () => setVersion(count => count + 1);
                    picture.onerror = () => pictures.current.set(key, null);
                    picture.src = path;
                    pictures.current.set(key, picture);
                }
            }
            const picture = pictures.current.get(key) ?? null;
            return picture !== null && picture.complete && picture.naturalWidth > 0 ? picture : null;
        };
        return {
            version,
            icon: (name: string, recipe: boolean) => loaded(`${recipe ? 'recipe' : 'item'}:${name}`, () => factorioIconPath(name, recipe)),
            quality: (quality: string) => loaded(`quality:${quality}`, () => `/images/inserter-preview/badge-${quality}.png`),
            arms: () => loaded('arms', () => ARMS),
        };
    }, [version]);
}
