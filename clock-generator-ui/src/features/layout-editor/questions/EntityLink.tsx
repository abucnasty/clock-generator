import { Fragment } from 'react';
import { Link } from '@mui/material';
import { mentionsIn, type Mention, type NamedEntity } from '@/utils/entityMentions';
import { useBuildEditor, type BuildEditor } from '../editorPart';
import { piecesOf } from '../model/entities';
import { focusCameraOf, hullOf } from '../pictureLayers/focusCamera';

/** Selects these entities and moves the picture camera to show them (in Diagram, selects only) */
export function selectAndShowEntities(editor: BuildEditor, entity_numbers: readonly number[]) {
    const present = entity_numbers.filter(number => editor.entityOf(number) !== null);
    if (present.length === 0) return;
    editor.select(present);
    if (editor.view === 'diagram') return;
    const camera = editor.picture()?.camera() ?? null;
    if (camera === null) return;
    const rect = hullOf(present.flatMap(number => {
        const entity = editor.entityOf(number);
        return entity === null ? [] : editor.scene.by_key.get(entity.key)?.rect ?? [];
    }));
    if (rect !== null) editor.setCamera(focusCameraOf(rect, camera.zoom, editor.picture_size));
}

/** A link to an entity in the picture; renders plain text when that entity is no longer in the build */
export function EntityLinkButton({ entity_number, label, text = label, aria_label }: {
    entity_number: number;
    label: string;
    text?: string;
    aria_label?: string;
}) {
    const editor = useBuildEditor();
    const entity = editor.entityOf(entity_number);
    if (entity === null) return <span>{text}</span>;
    const pieces = piecesOf(editor.entities, entity);
    return <Link component="button" type="button" variant="inherit" color="inherit" aria-label={aria_label ?? (text === label ? undefined : label)}
        sx={{ verticalAlign: 'baseline', textAlign: 'left', fontWeight: 600, userSelect: 'text' }}
        onPointerEnter={() => editor.point(pieces)} onPointerLeave={() => editor.point([])}
        onFocus={() => editor.point(pieces)} onBlur={() => editor.point([])}
        onClick={() => selectAndShowEntities(editor, pieces)}>
        {text}
    </Link>;
}

/** Renders text with precomputed entity mention links, falling back to plain text if an entity is gone */
export function LinkedText({ text, matches }: { text: string; matches: readonly Mention[] }) {
    const editor = useBuildEditor();
    if (matches.length === 0) return <>{text}</>;
    return <>
        {matches.map(({ from, to, name, entity }, index) => {
            const number = 'entity_number' in entity ? entity.entity_number : entity.line;
            const present = editor.entityOf(number) !== null;
            return <Fragment key={from}>
                {text.slice(matches[index - 1]?.to ?? 0, from)}
                {present ? <EntityLinkButton entity_number={number} label={name} text={text.slice(from, to)} /> : text.slice(from, to)}
            </Fragment>;
        })}
        {text.slice(matches.at(-1)?.to ?? 0)}
    </>;
}

/** A finished sentence whose named entities become links to the picture, falling back to plain text if gone */
export function ProblemLinkedText({ text, names }: { text: string; names: readonly NamedEntity[] }) {
    return <LinkedText text={text} matches={mentionsIn(text, names)} />;
}
