import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConfigFormData } from '../utils/configForm/formData';
import { entersEditingDialog, isInOtherDialog, isTextField, isUndoShortcut } from '../utils/undoKeys';
import {
    createUndoEntry,
    describeConfigEdit,
    sameForm,
    settleUndoEntry,
    undoMessageInput,
    undoOutcome,
    UNDO_KEY_HINT,
    UNDO_WITHDRAWN_MESSAGE,
    type UndoEntry,
} from '../utils/undoSnapshot';
import { useAnnounce, useAnnounceMessage, useDismissMessage, useNotify } from './useMessages';

const UNDO_HINT = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? UNDO_KEY_HINT.mac : UNDO_KEY_HINT.other;

/** Where focus goes when nothing it was on is left: the selected Configure/Results toggle, always in the header */
const FOCUS_FALLBACK = '[data-focus-fallback] [aria-pressed="true"]';

/** Where focus goes when the player leaves an Undo message from inside it */
interface ReturnFocus {
    /** What had focus when the action was taken (a delete button is gone after its delete) */
    offered_from: HTMLElement | null;
    /** What last had focus outside the message: the next row's delete button, the menu button the menu went back to */
    next: HTMLElement | null;
    /** After an Undo of a delete, the name of the deleted entity's delete button, which is back */
    restored_label: string | null;
    undone: boolean;
}

const usable = (element: HTMLElement | null) => (element?.isConnected && element !== document.body ? element : null);

function returnTarget(record: ReturnFocus): HTMLElement | null {
    if (record.undone && record.restored_label) {
        const restored = document.querySelector<HTMLElement>(`[data-row-delete][aria-label="${CSS.escape(record.restored_label)}"]`);
        if (restored) return restored;
    }
    return usable(record.offered_from) ?? usable(record.next) ?? document.querySelector<HTMLElement>(FOCUS_FALLBACK);
}

/**
 * The safety net for build edits: each says what it did in a message with an Undo
 * button, which puts the whole form back as it was just before. Ctrl+Z (Cmd+Z) does the same while Undo is offered,
 * outside a text field and an editing dialog. There is one slot, and no timer: the offer lasts until another action
 * replaces it, the message is closed, an editing dialog opens, the player starts a check or a generation or opens
 * another build. Ordinary field edits replace the offer too, with rapid typing in one input grouped into one edit.
 */
export function useUndo(
    config: ConfigFormData,
    setConfig: React.Dispatch<React.SetStateAction<ConfigFormData>>,
    is_loaded: boolean,
    build_id = 'active-build',
) {
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const announce = useAnnounce();
    const announceMessage = useAnnounceMessage();
    const [entry, setEntry] = useState<UndoEntry | null>(null);

    // read by the handlers, which may run after an await, so they see the form as it is then
    const config_ref = useRef(config);
    const is_loaded_ref = useRef(is_loaded);
    const entry_ref = useRef(entry);
    const counter_ref = useRef(0);
    const observed_ref = useRef({ config, isLoaded: is_loaded, buildId: build_id });
    const undone_form_ref = useRef<ConfigFormData | null>(null);
    const typing_ref = useRef<{ id: number; field: Element; key: string; at: number } | null>(null);
    // the message showing the entry, and where focus goes from it
    const message_id_ref = useRef<number | null>(null);
    const return_ref = useRef<ReturnFocus | null>(null);
    // what an Undo of the entry with this id does instead of putting the form back, when its action opened another build
    const revert_ref = useRef<{ id: number; revert: (snapshot: ConfigFormData) => void } | null>(null);
    useEffect(() => {
        config_ref.current = config;
        is_loaded_ref.current = is_loaded;
    }, [config, is_loaded]);

    useEffect(() => {
        entry_ref.current = entry;
        if (entry === null) revert_ref.current = null;
        // withdrawn: its message goes too
        if (entry === null && message_id_ref.current !== null) {
            dismiss(message_id_ref.current);
            message_id_ref.current = null;
        }
    }, [entry, dismiss]);

    const { offerUndo, withdrawUndo, undo } = useMemo(() => {
        const show = (next: UndoEntry | null, record: ReturnFocus | null, defer_announcement = false) => {
            entry_ref.current = next;
            setEntry(next);
            if (next === null) {
                if (message_id_ref.current !== null) dismiss(message_id_ref.current);
                message_id_ref.current = null;
                return;
            }
            const for_this = record ?? return_ref.current;
            const message_id = notify({
                ...undoMessageInput(next, {
                    hint: UNDO_HINT,
                    onUndo: () => undo(next.id),
                    // closed, or replaced by another message: the offer goes with it
                    onClose: () => {
                        if (entry_ref.current?.id === next.id) entry_ref.current = null;
                        setEntry((current) => (current?.id === next.id ? null : current));
                    },
                    returnFocus: () => (for_this ? returnTarget(for_this) : null),
                }),
                ...(defer_announcement ? { defer_announcement: true } : {}),
            });
            message_id_ref.current = message_id;
            return (suffix?: string) => announceMessage(message_id, suffix);
        };

        /** Puts back the form from before the entry's action, if that entry is still the one offered */
        const undo = (id: number) => {
            const current = entry_ref.current;
            if (current?.id !== id) return;
            const outcome = undoOutcome(current);
            if (!outcome) return;
            if (return_ref.current) return_ref.current.undone = true;
            const revert = revert_ref.current?.id === id ? revert_ref.current.revert : null;
            undone_form_ref.current = outcome.form;
            typing_ref.current = null;
            if (revert) {
                revert(outcome.form);
            } else {
                setConfig(outcome.form);
            }
            show(outcome.next, null);
        };

        /**
         * Offers Undo for the action about to be applied: call it just before the edit. A message function gets the
         * form as it is and returns null when the action would change nothing, which offers nothing. `restoredLabel`
         * names the delete button that an Undo brings back, for focus to go to. `revert` is called with the form from
         * before instead of putting it back, for an action that opened another build (Delete build, a share link): its
         * Undo changes which build is open, not only the form.
         */
        const offerUndo = (
            message: string | ((form: ConfigFormData) => string | null),
            options?: {
                restoredLabel?: (form: ConfigFormData) => string | null;
                revert?: (snapshot: ConfigFormData) => void;
                /** Keep Undo immediate, but announce it together with the replacement's asynchronous outcome */
                defer_announcement?: boolean;
                /** An already guarded whole-build snapshot supplied by its authoritative owner. */
                snapshot?: ConfigFormData;
            },
        ) => {
            const form = options?.snapshot ?? config_ref.current;
            const text = typeof message === 'function' ? message(form) : message;
            if (text === null) return;
            const record: ReturnFocus = {
                offered_from: document.activeElement instanceof HTMLElement ? document.activeElement : null,
                next: null,
                restored_label: options?.restoredLabel?.(form) ?? null,
                undone: false,
            };
            return_ref.current = record;
            // before the saved build is loaded, the form is the default one, which is not the player's to go back to
            const entry = createUndoEntry(++counter_ref.current, text, form, is_loaded_ref.current);
            revert_ref.current = options?.revert ? { id: entry.id, revert: options.revert } : null;
            return show(entry, record, options?.defer_announcement);
        };

        /**
         * Ends the offer without a word: for the player's own press of Generate or Check, which accepts the build (decided
         * 2026-10-14), and for opening another build, which replaces the form. The message goes with it, and
         * Ctrl/Cmd+Z is the browser's again.
         */
        const withdrawUndo = () => {
            entry_ref.current = null;
            typing_ref.current = null;
            setEntry(null);
        };

        return { offerUndo, withdrawUndo, undo };
    }, [notify, dismiss, announceMessage, setConfig]);

    // One owner catches every persisted configuration edit, including new inline controls and both diagram views.
    // Explicit offers made just before an action retain their detailed messages and whole-build restore callbacks.
    useEffect(() => {
        const previous = observed_ref.current;
        observed_ref.current = { config, isLoaded: is_loaded, buildId: build_id };
        if (config === previous.config && build_id === previous.buildId) return;
        const current = entry_ref.current;
        // A guarded replacement may capture edits newer than the last React commit. Its explicit
        // snapshot is authoritative even when it differs from the previously observed form.
        const explicitly_offered = current !== null && current.after === undefined;
        if (undone_form_ref.current === config) {
            undone_form_ref.current = null;
            return;
        }
        undone_form_ref.current = null;
        if (explicitly_offered) {
            if (build_id === previous.buildId && sameForm(config, current.before)) {
                withdrawUndo();
                return;
            }
            const settled = settleUndoEntry(current, config);
            entry_ref.current = settled;
            setEntry(settled);
            typing_ref.current = null;
            return;
        }
        if (build_id !== previous.buildId || !previous.isLoaded || !is_loaded) {
            withdrawUndo();
            return;
        }
        if (sameForm(config, previous.config)) return;

        const description = describeConfigEdit(previous.config, config);
        const field = document.activeElement;
        const at = Date.now();
        const typing = typing_ref.current;
        if (current && typing?.id === current.id && typing.field === field && typing.key === description.key && at - typing.at < 900 && isTextField(field)) {
            const grouped = { ...current, after: config };
            entry_ref.current = grouped;
            setEntry(grouped);
            typing.at = at;
            return;
        }
        offerUndo(description.message, { snapshot: previous.config });
        const offered = entry_ref.current;
        if (offered) {
            const settled = { ...offered, after: config };
            entry_ref.current = settled;
            setEntry(settled);
            typing_ref.current = field && isTextField(field) ? { id: offered.id, field, key: description.key, at } : null;
        }
    }, [config, is_loaded, build_id, offerUndo, withdrawUndo]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (!isUndoShortcut(event)) return;
            const current = entry_ref.current;
            const target = event.target instanceof Element ? event.target : null;
            if (!current?.snapshot || isTextField(target) || isInOtherDialog(target)) return;
            event.preventDefault();
            undo(current.id);
        };
        const onFocusIn = (event: FocusEvent) => {
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (!target) return;
            // an editing dialog opening withdraws the offer, as an Undo would change the entity it shows; a screen reader
            // user is told, since the message goes without anything they did to it
            if (entersEditingDialog(target, event.relatedTarget)) {
                if (entry_ref.current?.snapshot) {
                    announce(UNDO_WITHDRAWN_MESSAGE);
                }
                setEntry(null);
                entry_ref.current = null;
                typing_ref.current = null;
                return;
            }
            const record = return_ref.current;
            if (record && target !== record.offered_from && !target.closest('[data-message]')) {
                record.next = target;
            }
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('focusin', onFocusIn);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('focusin', onFocusIn);
        };
    }, [undo, announce]);

    return { offerUndo, withdrawUndo };
}
