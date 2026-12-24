import { Link } from '@mui/material';
import { Fragment, useContext, useMemo, useRef, type ReactNode } from 'react';
import type { GroundInserterNote } from '@/utils/configForm/formData';
import { mentionsIn, type NamedEntity } from '@/utils/entityMentions';
import { pictureOf } from '@/utils/questionLayoutFeed';
import { placeInPicture, type MessageEntity } from '@/utils/selectionIds';
import type { PastedBlueprint } from '@/worker/types';
import { PictureLinksContext } from './usePictureLinks';

/** Lets the messages inside link to the picture of `pasted`; null where the dialog shows no picture */
export function PictureLinks({ pasted, ground, children }: { pasted: PastedBlueprint | null; ground: readonly GroundInserterNote[]; children: ReactNode }) {
    const show = useRef<((entity: MessageEntity, name: string) => void) | null>(null);
    const links = useMemo(() => pasted === null ? null : { show, placeOf: (entity: MessageEntity) => placeInPicture(pictureOf(pasted), ground, entity) }, [pasted, ground]);
    return <PictureLinksContext value={links}>{children}</PictureLinksContext>;
}

/** The name of an entity in a message: a link to its place in the picture, or plain text where the picture does not show it */
export function PictureLink({ entity, name, text = name }: { entity: MessageEntity; name: string; text?: string }) {
    const links = useContext(PictureLinksContext);
    if (links === null || links.placeOf(entity) === null) return text;
    return <Link component="button" type="button" variant="inherit" color="inherit" aria-label={text === name ? undefined : name}
        sx={{ verticalAlign: 'baseline', textAlign: 'left', userSelect: 'text' }} onClick={() => links.show.current?.(entity, name)}>{text}</Link>;
}

/** A finished message with a link at the first mention of each entity its record names */
export function LinkedText({ text, names }: { text: string; names: readonly NamedEntity[] }) {
    const mentions = mentionsIn(text, names);
    return <>
        {mentions.map(({ from, to, name, entity }, index) => <Fragment key={from}>
            {text.slice(mentions[index - 1]?.to ?? 0, from)}
            <PictureLink entity={entity} name={name} text={text.slice(from, to)} />
        </Fragment>)}
        {text.slice(mentions.at(-1)?.to ?? 0)}
    </>;
}
