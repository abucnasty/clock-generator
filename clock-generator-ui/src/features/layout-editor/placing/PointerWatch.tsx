import { useEffect, useRef } from 'react';
import { useBuildEditor } from '../editorPart';
import { watchPointer } from './pointerPlace';

/** Lies over the picture without drawing anything, so that a key knows what the pointer is on */
export function PointerWatch() {
    const { picture } = useBuildEditor();
    const place = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const element = place.current?.closest<HTMLElement>('[data-layout-picture]');
        const handle = picture();
        return element && handle !== null ? watchPointer(element, handle) : undefined;
    }, [picture]);
    return <span ref={place} hidden />;
}
