import { useMemo, useRef, useState } from 'react';
import { factorioIconPath } from '../utils/factorioIcon';

/**
 * The icons the route canvas draws, loaded once each: `icon` gives a picture once it has loaded and null before (or where
 * there is none). A picture that loads changes the returned object, so the canvas paints again with it.
 */
export function useRouteIcons() {
    const [version, setVersion] = useState(0);
    const pictures = useRef(new Map<string, HTMLImageElement | null>());
    return useMemo(() => ({
        version,
        icon(name: string, recipe: boolean): CanvasImageSource | null {
            const key = `${recipe ? 'recipe' : 'item'}:${name}`;
            if (!pictures.current.has(key)) {
                const path = typeof Image === 'undefined' ? null : factorioIconPath(name, recipe);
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
        },
    }), [version]);
}
