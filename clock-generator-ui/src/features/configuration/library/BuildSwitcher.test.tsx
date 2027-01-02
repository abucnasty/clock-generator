// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import { REMOVED_BUILD_SENTENCE } from '@/utils/buildLibrary';
import { BuildSwitcher } from './BuildSwitcher';

const builds = [
    { id: 'z', title: 'Oldest 10', secondary: null, refused: { problem: 'damaged' as const, sentence: 'This build is damaged, so this site cannot open it.' } },
    { id: 'a', title: 'Utility science 320', secondary: null },
    { id: 'b', title: 'Plastic 90', secondary: null, refused: { problem: 'form' as const, sentence: 'Made before the Layout view. This site no longer opens it.' } },
];

function open(props: Partial<Parameters<typeof BuildSwitcher>[0]> = {}) {
    const handlers = { onOpen: vi.fn(), onNew: vi.fn(), onDuplicate: vi.fn(), onRename: vi.fn(), onDelete: vi.fn(),
        onDownloadRefused: vi.fn(), onRemoveRefused: vi.fn(), onUndoRemoved: vi.fn() };
    const shown = show(<BuildSwitcher builds={builds} current_id="a" current_title="Utility science 320" {...handlers} {...props} />);
    return { ...shown, ...handlers };
}

describe('Your builds with builds that are not opened', () => {
    it('says why, with Download and Remove and no way to open it', async () => {
        const { user } = open();
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        const menu = screen.getByRole('menu');
        expect(menu.textContent).toContain('Plastic 90');
        expect(menu.textContent).toContain('Made before the Layout view. This site no longer opens it.');
        expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Utility science 320']);
        expect(screen.getByRole('menuitem', { name: 'Download Plastic 90' })).toBeDefined();
        expect(screen.getByRole('menuitem', { name: 'Remove Plastic 90' })).toBeDefined();
    });

    it('lists them after the builds that open and after what the menu does', async () => {
        const { user } = open();
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        const text = screen.getByRole('menu').textContent!;
        const order = ['Utility science 320', 'New build', 'Delete build', 'Oldest 10', 'Plastic 90'].map(part => text.indexOf(part));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('downloads and removes it by its id', async () => {
        const { user, onDownloadRefused, onRemoveRefused, onOpen } = open();
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        await user.click(screen.getByRole('menuitem', { name: 'Download Plastic 90' }));
        expect(onDownloadRefused).toHaveBeenCalledWith('b');
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        await user.click(screen.getByRole('menuitem', { name: 'Remove Plastic 90' }));
        expect(onRemoveRefused).toHaveBeenCalledWith('b');
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('marks a removed one, with Undo and Download in place of Remove, also when the list is read only', async () => {
        const removed = builds.map(build => build.id === 'b' ? { ...build, refused: { ...build.refused!, removed: true, sentence: REMOVED_BUILD_SENTENCE } } : build);
        const { user, onUndoRemoved, onDownloadRefused } = open({ builds: removed, read_only: true });
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        expect(screen.getByRole('menu').textContent).toContain(`Plastic 90${REMOVED_BUILD_SENTENCE}`);
        expect(screen.queryByRole('menuitem', { name: 'Remove Plastic 90' })).toBeNull();
        await user.click(screen.getByRole('menuitem', { name: 'Undo Plastic 90' }));
        expect(onUndoRemoved).toHaveBeenCalledWith('b');
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        await user.click(screen.getByRole('menuitem', { name: 'Download Plastic 90' }));
        expect(onDownloadRefused).toHaveBeenCalledWith('b');
    });

    it('keeps Download and New build, and disables Remove, Duplicate, Rename and Delete when the list is read only', async () => {
        const { user } = open({ read_only: true });
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        expect(screen.getByRole('menuitem', { name: 'Download Plastic 90' }).getAttribute('aria-disabled')).not.toBe('true');
        expect(screen.getByRole('menuitem', { name: 'Remove Plastic 90' }).getAttribute('aria-disabled')).toBe('true');
        expect(screen.getByRole('menuitem', { name: 'New build' }).getAttribute('aria-disabled')).not.toBe('true');
        expect(screen.getByRole('menuitem', { name: 'Duplicate build' }).getAttribute('aria-disabled')).toBe('true');
        expect(screen.getByRole('menuitem', { name: 'Rename build…' }).getAttribute('aria-disabled')).toBe('true');
        expect(screen.getByRole('menuitem', { name: 'Delete build' }).getAttribute('aria-disabled')).toBe('true');
    });

    it('offers one New build entry and calls onNew', async () => {
        const { user, onNew } = open();
        await user.click(screen.getByRole('button', { name: 'Build: Utility science 320' }));
        expect(screen.queryByRole('menuitem', { name: 'New build in the Layout view' })).toBeNull();
        await user.click(screen.getByRole('menuitem', { name: 'New build' }));
        expect(onNew).toHaveBeenCalledTimes(1);
    });
});
