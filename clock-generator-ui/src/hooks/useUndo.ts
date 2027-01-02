import { useEffect, useMemo, useRef } from 'react';
import type { ConfigFormData } from '../utils/configForm/formData';
import { isInOtherDialog, isTextField, isUndoShortcut } from '../utils/undoKeys';
import {
    createUndoEntry,
    describeConfigEdit,
    sameForm,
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

interface UndoCallbacks {
    /** Runs right before the snapshot is put back when the user accepts Undo. */
    onUndo?: () => void;
    revert?: (snapshot: ConfigFormData) => void;
    /** The action leaves the form as it is, as Remove of another build: the next edit ends the offer, and what the page does and says by itself does not */
    keeps_form?: boolean;
    /** Release what was set aside when this offer expires without being accepted. */
    onExpire?: () => void;
}

type ActiveEntry = UndoEntry & UndoCallbacks;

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
    onAnyUndo?: () => void,
) {
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const announce = useAnnounce();
    const announceMessage = useAnnounceMessage();
    const on_any_undo_ref = useRef(onAnyUndo);
    useEffect(() => { on_any_undo_ref.current = onAnyUndo; }, [onAnyUndo]);

    // read by the handlers, which may run after an await, so they see the form as it is then
    const config_ref = useRef(config);
    const is_loaded_ref = useRef(is_loaded);
    const entry_ref = useRef<ActiveEntry | null>(null);
    const editors = useRef(0);
    const counter_ref = useRef(0);
    const observed_ref = useRef({ config, isLoaded: is_loaded, buildId: build_id });
    const undone_form_ref = useRef<ConfigFormData | null>(null);
    const typing_ref = useRef<{ id: number; field: Element; key: string; at: number } | null>(null);
    // the message showing the entry, and where focus goes from it
    const message_id_ref = useRef<number | null>(null);
    const return_ref = useRef<ReturnFocus | null>(null);
    useEffect(() => {
        config_ref.current = config;
        is_loaded_ref.current = is_loaded;
    }, [config, is_loaded]);

    const { offerUndo, withdrawUndo, attachNotice, undo, registerEditor, isEditing } = useMemo(() => {
        // Entry and message must retire together even if React batches an offer and its withdrawal.
        const retire = (accepted: boolean) => {
            const previous = entry_ref.current;
            entry_ref.current = null;
            typing_ref.current = null;
            if (message_id_ref.current !== null) dismiss(message_id_ref.current);
            message_id_ref.current = null;
            if (!accepted) previous?.onExpire?.();
        };
        const withdrawUndo = () => retire(false);
        const show = (next: ActiveEntry, record: ReturnFocus, defer_announcement = false) => {
            entry_ref.current?.onExpire?.();
            entry_ref.current = next;
            const message_id = notify({
                ...undoMessageInput(next, {
                    hint: UNDO_HINT,
                    onUndo: () => undo(next.id),
                    // closed, or replaced by another message: the offer goes with it
                    onClose: () => {
                        if (entry_ref.current?.id !== next.id) return;
                        message_id_ref.current = null;
                        withdrawUndo();
                    },
                    returnFocus: () => returnTarget(record),
                }),
                ...(next.keeps_form ? { takesNews: attachNotice } : {}),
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
            undone_form_ref.current = outcome.form;
            retire(true);
            on_any_undo_ref.current?.();
            current.onUndo?.();
            if (current.revert) current.revert(outcome.form);
            else setConfig(outcome.form);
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
            options?: UndoCallbacks & {
                restoredLabel?: (form: ConfigFormData) => string | null;
                /** Keep Undo immediate, but announce it together with the replacement's asynchronous outcome */
                defer_announcement?: boolean;
                /** An already guarded whole-build snapshot supplied by its authoritative owner. */
                snapshot?: ConfigFormData;
                /** Say what was done and offer no Undo of it, by the button or the key */
                without_undo?: boolean;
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
            const entry = createUndoEntry(++counter_ref.current, text, form, is_loaded_ref.current && options?.without_undo !== true);
            return show({ ...entry, settled: options?.keeps_form === true, onUndo: options?.onUndo, revert: options?.revert, onExpire: options?.onExpire, keeps_form: options?.keeps_form }, record, options?.defer_announcement);
        };

        const registerEditor = () => {
            editors.current++;
            // Undo could replace the row being edited. Tell screen reader users why the offer disappeared.
            if (entry_ref.current?.snapshot) announce(UNDO_WITHDRAWN_MESSAGE);
            withdrawUndo();
            return () => { editors.current--; };
        };
        /** Appends a one-time notice to an active Undo offer without withdrawing it; false when no Undo is active. */
        const attachNotice = (notice: string): boolean => {
            const current = entry_ref.current;
            if (!current?.snapshot) return false;
            // each save of another tab brings the same news again
            if (current.message.includes(notice)) return true;
            const next: ActiveEntry = { ...current, id: ++counter_ref.current, message: `${current.message} ${notice}` };
            if (typing_ref.current?.id === current.id) typing_ref.current = { ...typing_ref.current, id: next.id };
            entry_ref.current = next;
            const record = return_ref.current ?? { offered_from: null, next: null, restored_label: null, undone: false };
            const message_id = notify({
                ...undoMessageInput(next, {
                    hint: UNDO_HINT,
                    onUndo: () => undo(next.id),
                    onClose: () => {
                        if (entry_ref.current?.id !== next.id) return;
                        message_id_ref.current = null;
                        withdrawUndo();
                    },
                    returnFocus: () => returnTarget(record),
                }),
                ...(next.keeps_form ? { takesNews: attachNotice } : {}),
            });
            message_id_ref.current = message_id;
            return true;
        };
        return { offerUndo, withdrawUndo, attachNotice, undo, registerEditor, isEditing: () => editors.current > 0 };
    }, [notify, dismiss, announceMessage, announce, setConfig]);

    // One owner catches every persisted configuration edit, including new inline controls and both diagram views.
    // Explicit offers made just before an action retain their detailed messages and whole-build restore callbacks.
    useEffect(() => {
        const previous = observed_ref.current;
        observed_ref.current = { config, isLoaded: is_loaded, buildId: build_id };
        // the same form under another id: the page saved the open build as a new one, and no other build was opened
        if (config === previous.config && (build_id === previous.buildId || entry_ref.current?.keeps_form)) return;
        const before = previous.config._layout, layout = config._layout;
        // the rows that the worker read from the build are no edit: what Undo offers stays
        if (build_id === previous.buildId && layout !== undefined && before?.past === layout.past && before.future === layout.future) return;
        const current = entry_ref.current;
        // A guarded replacement may capture edits newer than the last React commit. Its explicit
        // snapshot is authoritative even when it differs from the previously observed form.
        const explicitly_offered = current !== null && !current.settled;
        if (undone_form_ref.current === config) {
            undone_form_ref.current = null;
            return;
        }
        undone_form_ref.current = null;
        const settle = (entry: ActiveEntry) => {
            entry_ref.current = { ...entry, settled: true };
        };
        if (explicitly_offered) {
            // one with its own way back can have changed more than the form, as the build's name
            if (current.revert === undefined && build_id === previous.buildId && sameForm(config, current.before)) {
                withdrawUndo();
                return;
            }
            settle(current);
            typing_ref.current = null;
            return;
        }
        if (build_id !== previous.buildId || !previous.isLoaded || !is_loaded) {
            withdrawUndo();
            return;
        }
        if (sameForm(config, previous.config)) return;
        // a build saved as its entities has its own Undo and Redo, a step at a time
        if (before !== undefined && layout !== undefined) {
            withdrawUndo();
            return;
        }

        const description = describeConfigEdit(previous.config, config);
        const field = document.activeElement;
        const at = Date.now();
        const typing = typing_ref.current;
        if (current && typing?.id === current.id && typing.field === field && typing.key === description.key && at - typing.at < 900 && isTextField(field)) {
            typing.at = at;
            return;
        }
        offerUndo(description.message, { snapshot: previous.config });
        const offered = entry_ref.current;
        if (offered) {
            settle(offered);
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
    }, [undo]);

    return { offerUndo, withdrawUndo, attachNotice, registerEditor, isEditing };
}
