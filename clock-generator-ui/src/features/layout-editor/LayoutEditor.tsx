import { useEffect, useImperativeHandle, useMemo, useState, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Box } from '@mui/material';
import { useConfigurationState, type LayoutEditorHandle } from '@/features/configuration';
import { focusProblemTarget } from '@/utils/firstProblem';
import { EditorContext, entriesOf } from './editorPart';
import { EditorPicture } from './EditorPicture';
import { EditorToolbar } from './EditorToolbar';
import { EntitySettings } from './EntitySettings';
import { entityOfTarget } from './model/showTarget';
import { EDITOR_PARTS } from './parts';
import { Register } from './Register';
import { SetpointBar } from './SetpointBar';
import { useLayoutEditor, type EditedLayout } from './useLayoutEditor';

interface LayoutEditorProps {
    layout: EditedLayout;
    /** Whether the page shows it: the keys are the editor's only then */
    active: boolean;
    /** The field that chooses the research */
    research: ReactNode;
    ref?: Ref<LayoutEditorHandle>;
}

const COLUMN = { display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 } as const;

/** Where a key belongs to what is typed in, or to a dialog over the page */
const isTyping = (target: EventTarget | null) => target instanceof Element && target.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="menu"], [role="listbox"]') !== null;

/** A build that is edited on its picture: the setpoint and the register at the left, the picture with its bar beside them */
export function LayoutEditor({ layout, active, research, ref }: LayoutEditorProps) {
    const { config, build_entry_ref, validation_issues } = useConfigurationState();
    const state = useLayoutEditor(layout, config, EDITOR_PARTS);
    const { editor } = state;
    const [filter, setFilter] = useState('all');
    const context = useMemo(() => ({ editor, parts: EDITOR_PARTS }), [editor]);

    useEffect(() => {
        if (!active) return;
        const keys = entriesOf(EDITOR_PARTS, part => part.keys, ({ key, ctrl, shift }) => `${ctrl ?? false}:${shift ?? false}:${key}`);
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || isTyping(event.target)) return;
            const found = keys.find(({ key, ctrl = false, shift = false }) => key === event.key.toLowerCase() && ctrl === (event.ctrlKey || event.metaKey) && shift === event.shiftKey);
            if (found !== undefined && found.run(editor) !== false) event.preventDefault();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [active, editor]);

    useImperativeHandle(ref, () => ({
        show(target) {
            const entity = entityOfTarget(target, editor.entities, validation_issues);
            // on the page before the focus moves: the setpoint stands where the settings were, or the settings of the entity
            flushSync(() => editor.select(entity === null ? [] : [entity.entity_number]));
            focusProblemTarget(target);
        },
    }), [editor, validation_issues]);

    return <EditorContext value={context}>
        <Box data-layout-editor="" sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '408px minmax(0, 1fr)' },
            height: { md: 'calc(100dvh - var(--app-header-height, 54px) - var(--footer-height))' }, minHeight: { md: 420 }, bgcolor: 'var(--studio-panel)' }}>
            <Box sx={{ ...COLUMN, borderRight: { md: '1px solid var(--studio-frame)' } }}>
                {state.settings !== null ? <EntitySettings entity={state.settings} onBack={state.closeSettings} /> : <>
                    <SetpointBar research={research} />
                    <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                        <Register filter={filter} onFilterChange={setFilter} onPaste={() => build_entry_ref.current?.pasteFromFactorio()} onTryExample={() => build_entry_ref.current?.openExamples()} />
                    </Box>
                </>}
            </Box>
            <Box sx={{ ...COLUMN, height: { xs: '70vh', md: 'auto' }, order: { xs: -1, md: 0 } }}>
                <EditorToolbar />
                <EditorPicture state={state} />
            </Box>
        </Box>
    </EditorContext>;
}
