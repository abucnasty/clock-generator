// @vitest-environment happy-dom
import { render, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, it, vi } from 'vitest';
import { EditingDialog } from '@/controls/AppDialog';
import { EditingDialogContext } from '@/controls/editingDialogs';
import { build } from '@/test/fixtures';
import { useUndo } from './useUndo';

it('withdraws Undo before focus and blocks conversion until the last editor closes or unmounts', () => {
    const form = build();
    const { result } = renderHook(() => useUndo(form, vi.fn(), true));
    const { offerUndo, registerEditor, isEditing } = result.current;
    const onExpire = vi.fn();
    offerUndo('Edited the build', { onExpire });
    const dialogs = (first: boolean, second: boolean) => <StrictMode>
        <EditingDialogContext value={registerEditor}>
            <EditingDialog open={first} disableAutoFocus keepMounted />
            <EditingDialog open={second} disableAutoFocus keepMounted />
        </EditingDialogContext>
    </StrictMode>;
    const page = render(dialogs(true, false));
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(isEditing()).toBe(true);
    page.rerender(dialogs(true, true));
    page.rerender(dialogs(false, true));
    expect(isEditing()).toBe(true);
    page.rerender(dialogs(false, false));
    expect(isEditing()).toBe(false);
    page.rerender(dialogs(true, false));
    page.unmount();
    expect(isEditing()).toBe(false);
});

it('rejects opening an editor without an owner', () => {
    expect(() => render(<EditingDialog open />)).toThrow(/EditingDialogContext provider/);
});
