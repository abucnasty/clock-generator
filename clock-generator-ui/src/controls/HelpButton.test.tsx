// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import { HelpCommand } from './HelpButton';

it('offers manual copying after clipboard denial and confirms a successful retry', async () => {
    const command = '/c game.print(42)';
    const { user } = show(<HelpCommand command={command} />);
    const write = vi.spyOn(navigator.clipboard, 'writeText')
        .mockRejectedValueOnce(new Error('Clipboard access denied'))
        .mockResolvedValueOnce(undefined);
    try {
        await user.click(screen.getByRole('button', { name: 'Copy' }));
        expect(screen.getByRole('status').textContent).toContain('Select the command and copy it manually.');
        expect(screen.getByText(command).tagName).toBe('CODE');

        await user.click(screen.getByRole('button', { name: 'Copy' }));
        expect(write).toHaveBeenLastCalledWith(command);
        expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy();
        expect(screen.queryByRole('status')).toBeNull();
    } finally {
        write.mockRestore();
    }
});
