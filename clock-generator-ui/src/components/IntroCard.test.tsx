// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { IntroCard } from './IntroCard';

function showCard() {
    const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onDismiss: vi.fn() };
    return { ...show(<IntroCard {...handlers} />), ...handlers };
}

describe('the introduction card', () => {
    it('holds the heading, the sentence and the ways in', () => {
        const { container } = showCard();
        expect(screen.getByRole('heading', { name: 'Make a clock for your build' })).toBeTruthy();
        expect(container.textContent).toContain('This tool makes a circuit clock');
        for (const name of ['Paste from Factorio', 'Try an example', 'Build by hand', 'Hide this introduction']) {
            expect(screen.getByRole('button', { name })).toBeTruthy();
        }
    });

    it('holds no guide: no toggle, no region of it and none of its words', () => {
        const { container } = showCard();
        expect(screen.queryByRole('button', { name: 'How to export with the Sidecar mod', hidden: true })).toBeNull();
        // the card is one section, named by its own heading; the guide's region was a second one
        expect(screen.queryByRole('region', { name: 'How to export with the Sidecar mod', hidden: true })).toBeNull();
        expect(container.querySelectorAll('[role="region"], section')).toHaveLength(1);
        const text = container.textContent ?? '';
        for (const gone of ['Sidecar', 'Copy a blueprint of your build:', 'Click Generate']) {
            expect(text).not.toContain(gone);
        }
    });

    it('sends each button to its own handler, and Hide to onDismiss', async () => {
        const { user, onPaste, onTryExample, onBuildByHand, onDismiss } = showCard();
        await user.click(screen.getByRole('button', { name: 'Paste from Factorio' }));
        await user.click(screen.getByRole('button', { name: 'Try an example' }));
        await user.click(screen.getByRole('button', { name: 'Build by hand' }));
        expect(onPaste).toHaveBeenCalledTimes(1);
        expect(onTryExample).toHaveBeenCalledTimes(1);
        expect(onBuildByHand).toHaveBeenCalledTimes(1);
        expect(onDismiss).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Hide this introduction' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});
