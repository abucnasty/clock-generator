import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, memo } from 'react';
import { flushSync } from 'react-dom';
import { Box } from '@mui/material';
import type { Viewport } from '@xyflow/react';
import type { BuildView } from '@/components/BuildPanel';
import { useConfigurationState, type LayoutEditorHandle } from '@/features/configuration';
import type { RateDraft } from '@/controls/SetpointRateField';
import { TouchTargets } from '@/controls/TouchTargets';
import { ELEMENT_IDS, focusProblemTarget, type FocusTarget } from '@/utils/firstProblem';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { useGameNames } from '@/hooks/useGameNames';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { BuildEditorContext, EditorContext, entriesOf, useBuildEditor, useEditorParts } from './editorPart';
import { EditorDiagram } from './EditorDiagram';
import { EditorPicture } from './EditorPicture';
import { EditorToolbar } from './EditorToolbar';
import { EntitySettings, MultiEntitySettings } from './EntitySettings';
import { FieldDraftsProvider } from './inserters/FieldDraftsProvider';
import { piecesOf } from './model/entities';
import { entitiesOf, entityOfTarget } from './model/showTarget';
import { ListTables } from './ListTables';
import { LookOnly } from './LookOnly';
import { NARROW_BELOW } from './narrow';
import { EDITOR_PARTS } from './parts';
import type { ChoiceStorage } from './pictureLayers/pictureChoices';
import { allQuestionsOf } from './questions/questionState';
import { selectAndShowEntities, showEntities } from './questions/selectAndShow';
import { clearStaleReveal, hasPendingReveal } from './questions/revealBus';
import { Register } from './Register';
import { SetpointBar } from './SetpointBar';
import { useLayoutEditor, type EditedLayout } from './useLayoutEditor';

interface LayoutEditorProps {
    layout: EditedLayout;
    /** How the build is shown: its register or a table beside the picture, its diagram, or its picture to edit */
    view: BuildView;
    /** Whether the page shows it: the keys are the editor's only then */
    active: boolean;
    /** The field that chooses the research */
    research: ReactNode;
    /** The settings of the whole build, under the register */
    advanced: ReactNode;
    /** Keeps what the user chose to see in the picture */
    storage: ChoiceStorage;
    ref?: Ref<LayoutEditorHandle>;
}

const COLUMN = { display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 } as const;

const FRAME = { display: 'grid', height: { md: 'calc(100dvh - var(--app-header-height, 54px) - var(--footer-height) - var(--preview-bar-height, 0px))' }, minHeight: { md: 420 }, bgcolor: 'var(--studio-panel)' } as const;

/** Where a key belongs to what is typed in, a picker, or a dialog over the page */
const isTyping = (target: EventTarget | null) => target instanceof Element && target.closest('input, textarea, select, [contenteditable], [role="combobox"], [role="dialog"], [role="menu"], [role="listbox"]') !== null;

/** First keyboard stop of the register column in Layout and List, visible while focused, jumping straight to the picture. */
function SkipToPicture() {
    return <Box component="a" href="#layout-picture" data-skip-to-picture=""
        onClick={event => {
            event.preventDefault();
            document.querySelector<HTMLElement>('[data-route-diagram]')?.focus();
        }}
        sx={{
            '&:not(:focus)': VISUALLY_HIDDEN,
            '&:focus': {
                position: 'absolute', top: 4, left: 4, zIndex: 10,
                px: 1.5, py: 0.75, borderRadius: 1,
                bgcolor: 'var(--studio-head)', color: 'text.primary',
                fontSize: 13.5, fontWeight: 700, textDecoration: 'none',
                outline: '2px solid var(--studio-pulse)', outlineOffset: 0,
                boxShadow: 3,
            },
        }}>
        Skip to the picture
    </Box>;
}

/** The register with the Advanced settings under it. It can be long, and is not drawn again while the picture moves. */
const RegisterColumn = memo(function RegisterColumn({ filter, onFilterChange, advanced }: { filter: string; onFilterChange: (key: string) => void; advanced: ReactNode }) {
    const { build_entry_ref } = useConfigurationState();
    const { entities } = useBuildEditor();
    const parts = useEditorParts();
    const top = entriesOf(parts, part => part.register_top);
    const notices = entriesOf(parts, part => part.notices);
    return <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {top.map(piece => <piece.content key={piece.key} />)}
        {notices.map(notice => <notice.content key={notice.key} />)}
        <Register filter={filter} onFilterChange={onFilterChange} onPaste={() => build_entry_ref.current?.pasteFromFactorio()} onTryExample={() => build_entry_ref.current?.openExamples()} />
        {entities.length > 0 && advanced !== null && <Box sx={{ p: 1.5 }}>{advanced}</Box>}
    </Box>;
});

/** A build that is edited on its picture: the setpoint and the register at the left, the picture with its bar beside them */
export function LayoutEditor({ layout, view, active, research, advanced, storage, ref }: LayoutEditorProps) {
    const { config, engine_config, validation_issues, layout_wait, checked_coverage, setpoint_reason } = useConfigurationState();
    const { names } = useGameNames();
    const setpoint_problem = setpoint_reason ? setpointRefusalWords(setpoint_reason, names) : null;
    const state = useLayoutEditor(layout, config, engine_config, validation_issues, storage, EDITOR_PARTS, view, layout_wait, checked_coverage?.missingTarget, setpoint_problem);
    const { editor, build_editor } = state;
    const [filter, setFilter] = useState('all');
    // the settings of an entity and the List take the place of the setpoint, also while its rate is half typed
    const rate_draft = useState<RateDraft>(null);
    // the table of List: the one that was chosen last, or that has what was selected last, also in another view
    const [table, setTable] = useState<string | null>(null);
    const [followed, setFollowed] = useState<string | null>(null);
    const selected_key = editor.selected?.key ?? null;
    if (selected_key !== followed) {
        setFollowed(selected_key);
        const found = entriesOf(EDITOR_PARTS, part => part.tables).find(({ kinds }) => editor.selected !== null && kinds?.includes(editor.selected.kind));
        if (found && table !== 'issues') setTable(found.key);
    }
    const [diagram_view, setDiagramView] = useState<Viewport | null>(null);
    // what was in hand is put away with the view that it was taken in
    const { takeTool } = editor;
    useEffect(() => () => takeTool(null), [view, takeTool]);
    const context = useMemo(() => ({ editor: build_editor, parts: EDITOR_PARTS }), [build_editor]);

    // After a tap/selection on a narrow screen, bring the settings section into sight without covering it with the sticky header.
    const { narrow } = editor;
    const settings_key = state.settings?.key ?? (state.settings_many !== null ? `many:${state.settings_many.map(entity => entity.entity_number).join(',')}` : null);
    const seen_settings = useRef<string | null>(settings_key);
    useEffect(() => {
        const previous = seen_settings.current;
        seen_settings.current = settings_key;
        if (narrow && settings_key !== null && settings_key !== previous) {
            document.getElementById(ELEMENT_IDS.layoutSettings)?.scrollIntoView?.({ block: 'start' });
        }
    }, [narrow, settings_key]);

    useEffect(() => {
        if (!active) return;
        const keys = entriesOf(EDITOR_PARTS, part => part.keys, ({ key, ctrl, shift }) => `${ctrl ?? false}:${shift ?? false}:${key}`);
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.altKey || isTyping(event.target)) return;
            const found = keys.find(({ key, ctrl = false, shift = false }) => key === event.key.toLowerCase() && ctrl === (event.ctrlKey || event.metaKey) && shift === event.shiftKey);
            if (found !== undefined && found.run(editor) !== false) event.preventDefault();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [active, editor]);

    // Clear a stale reveal request once a current read no longer carries that question.
    useEffect(() => {
        if (editor.facts.read_state !== 'current') return;
        const open_keys = new Set(allQuestionsOf(editor.facts, editor.entityOf).map(question => question.key));
        clearStaleReveal(key => open_keys.has(key));
    }, [editor.facts, editor.entityOf]);

    const { closeSettings } = state;
    useImperativeHandle(ref, () => ({
        show(target) {
            const entity = entityOfTarget(target, editor.entities, validation_issues);
            const issue = target.kind === 'validation-issue' ? validation_issues.find(({ id }) => id === target.id) : undefined;
            if (target.kind === 'layout-issues') {
                if (editor.facts.read_state === 'current') {
                    const open_keys = new Set(allQuestionsOf(editor.facts, editor.entityOf).map(question => question.key));
                    clearStaleReveal(key => open_keys.has(key));
                }
                const revealing = hasPendingReveal();
                flushSync(() => {
                    if (view === 'list') setTable('issues');
                    else closeSettings();
                    if (target.entity_number !== undefined) {
                        const named = editor.entityOf(target.entity_number);
                        if (named !== null) showEntities(editor, piecesOf(editor.entities, named));
                    }
                });
                if (!revealing) focusProblemTarget(target);
                return;
            }
            if (entity !== null) {
                const entity_dest: FocusTarget = { kind: 'layout-entity', entity_number: entity.entity_number };
                const field_dest = issue?.field_target ?? (target.kind !== 'validation-issue' ? target : undefined);
                flushSync(() => {
                    selectAndShowEntities(editor, piecesOf(editor.entities, entity));
                });
                if (field_dest === undefined || !focusProblemTarget(field_dest)) {
                    focusProblemTarget(entity_dest);
                }
                return;
            }
            const dest: FocusTarget = target.kind === 'validation-issue'
                ? issue?.field_target ?? { kind: 'layout-issues' }
                : target;
            if (dest.kind === 'layout-issues') {
                flushSync(() => {
                    if (view === 'list') setTable('issues');
                    else closeSettings();
                });
                focusProblemTarget(dest);
                return;
            }
            flushSync(() => {
                if (view === 'list' && !dest.kind.startsWith('target-')) setTable('issues');
                editor.select([]);
            });
            if (!focusProblemTarget(dest)) {
                flushSync(() => {
                    if (view === 'list') setTable('issues');
                    else closeSettings();
                });
                focusProblemTarget({ kind: 'layout-issues' });
            }
        },
        select(selection) { editor.select(entitiesOf(editor.entities, selection)); },
    }), [editor, validation_issues, view, closeSettings]);

    const looks_only = view === 'diagram';
    const register = useMemo(() => <RegisterColumn filter={filter} onFilterChange={setFilter} advanced={looks_only ? null : advanced} />, [filter, advanced, looks_only]);
    const setpoint = <SetpointBar research={research} rate_draft={rate_draft} />;
    if (view === 'list') return <TouchTargets><FieldDraftsProvider entities={editor.entities} beltOf={editor.facts.beltOf}><BuildEditorContext value={context}><EditorContext value={editor}>
        <Box data-layout-editor="list" sx={{ ...FRAME, gridTemplateColumns: { xs: 'minmax(0, 1fr)', [NARROW_BELOW]: 'minmax(0, 1fr) clamp(408px, 38%, 520px)' } }}>
            <Box sx={{ ...COLUMN, position: 'relative', borderRight: { [NARROW_BELOW]: '1px solid var(--studio-frame)' } }}><SkipToPicture /><ListTables chosen={table} onChoose={setTable} register={register} /></Box>
            <Box sx={COLUMN}>
                <Box sx={{ ...COLUMN, flex: { xs: '0 0 auto', [NARROW_BELOW]: '0 0 45%' }, minHeight: { xs: 0, [NARROW_BELOW]: 260 } }}><EditorPicture state={state} /></Box>
                {editor.selected !== null ? <EntitySettings entity={editor.selected} /> : state.selected_many !== null && <MultiEntitySettings entities={state.selected_many} />}
            </Box>
        </Box>
    </EditorContext></BuildEditorContext></FieldDraftsProvider></TouchTargets>;
    return <TouchTargets><FieldDraftsProvider entities={editor.entities} beltOf={editor.facts.beltOf}><BuildEditorContext value={context}><EditorContext value={editor}>
        <Box data-layout-editor={view} sx={{ ...FRAME, gridTemplateColumns: { xs: 'minmax(0, 1fr)', [NARROW_BELOW]: '408px minmax(0, 1fr)' } }}>
            <Box sx={{ ...COLUMN, position: 'relative', borderRight: { [NARROW_BELOW]: '1px solid var(--studio-frame)' } }}>
                {!looks_only && <SkipToPicture />}
                {state.settings !== null ? <EntitySettings entity={state.settings} onBack={state.closeSettings} />
                    : state.settings_many !== null ? <MultiEntitySettings entities={state.settings_many} onBack={state.closeSettings} />
                        : <>{looks_only ? <Box sx={{ '& > p': { px: 1.5 } }}><LookOnly hint="The Diagram only shows these. Change them in Layout.">{setpoint}</LookOnly></Box> : setpoint}{register}</>}
            </Box>
            <Box sx={{ ...COLUMN, order: { xs: -1, [NARROW_BELOW]: 0 } }}>
                {looks_only ? <EditorDiagram shown={diagram_view} onLeave={setDiagramView} /> : <><EditorToolbar /><EditorPicture state={state} /></>}
            </Box>
        </Box>
    </EditorContext></BuildEditorContext></FieldDraftsProvider></TouchTargets>;
}
