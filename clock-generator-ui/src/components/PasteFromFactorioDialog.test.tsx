// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { BLUEPRINT_COPY_STEPS } from '../utils/blueprintPaste';
import { PASTE_DIALOG } from '../utils/wayIn';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';

describe('the Paste from Factorio guide', () => {
    it('says how to copy a blueprint, and leads to no mod', () => {
        show(<PasteFromFactorioDialog prompt={null} promptId={0} onSubmit={vi.fn()} onClose={vi.fn()} />);
        const dialog = screen.getByRole('dialog');
        const text = dialog.textContent ?? '';
        for (const step of BLUEPRINT_COPY_STEPS) expect(text).toContain(step);
        expect(text).not.toContain('Sidecar');
        // case-sensitive: the copy step "click Export to string" stays
        expect(text).not.toContain('export');
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('calls its box by what goes in it', () => {
        show(<PasteFromFactorioDialog prompt={null} promptId={0} onSubmit={vi.fn()} onClose={vi.fn()} />);
        expect(screen.getByRole('textbox', { name: PASTE_DIALOG.boxLabel })).toBeTruthy();
        expect(PASTE_DIALOG.boxLabel).toBe('Paste the blueprint here');
    });

    it('sends a blueprint pasted into its box at once', async () => {
        const onSubmit = vi.fn();
        const { user } = show(<PasteFromFactorioDialog prompt={null} promptId={0} onSubmit={onSubmit} onClose={vi.fn()} />);
        await user.click(screen.getByRole('textbox'));
        await user.paste('0eNqblueprint');
        expect(onSubmit).toHaveBeenCalledWith('0eNqblueprint');
    });
});
