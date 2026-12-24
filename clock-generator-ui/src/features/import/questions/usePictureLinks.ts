import { createContext } from 'react';
import type { MessageEntity, PicturePlace } from '@/utils/selectionIds';

/** The way from a message of the import dialog to the picture; null where the dialog shows no picture */
interface PictureLinks {
    /** Where the picture draws the entity; null where it does not */
    placeOf: (entity: MessageEntity) => PicturePlace | null;
    /** Set by the panel that owns the picture: moves the picture to the entity, marks it there and says its name */
    show: { current: ((entity: MessageEntity, name: string) => void) | null };
}

export const PictureLinksContext = createContext<PictureLinks | null>(null);
