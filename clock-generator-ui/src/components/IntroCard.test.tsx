// @vitest-environment happy-dom
import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { SETPOINT_HEADING_ID } from '../utils/introCard';
import { INTRO_BUTTONS } from '../utils/wayIn';
import { IntroCard } from './IntroCard';

function showCard() {
    const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onBuildInLayout: vi.fn(), onDismiss: vi.fn() };
    return { ...show(<IntroCard {...handlers} />), ...handlers };
}

describe('the introduction card', () => {

    it('sends each button to its own handler, and Hide to onDismiss', async () => {
        const { user, onPaste, onTryExample, onBuildByHand, onBuildInLayout, onDismiss } = showCard();
        await user.click(screen.getByRole('button', { name: 'Paste from Factorio' }));
        await user.click(screen.getByRole('button', { name: 'Try an example' }));
        await user.click(screen.getByRole('button', { name: 'Build by hand' }));
        await user.click(screen.getByRole('button', { name: 'Build in the Layout view' }));
        expect(onPaste).toHaveBeenCalledTimes(1);
        expect(onTryExample).toHaveBeenCalledTimes(1);
        expect(onBuildByHand).toHaveBeenCalledTimes(1);
        expect(onBuildInLayout).toHaveBeenCalledTimes(1);
        expect(onDismiss).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Hide this introduction' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('moves focus to Target Output when the focused card unmounts', () => {
        const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onBuildInLayout: vi.fn(), onDismiss: vi.fn() };
        const target = <h2 id={SETPOINT_HEADING_ID} tabIndex={-1}>Target Output</h2>;
        const view = show(<><IntroCard {...handlers} />{target}</>);
        const dismiss = screen.getByRole('button', { name: INTRO_BUTTONS.hide });
        act(() => dismiss.focus());
        expect(document.activeElement).toBe(dismiss);
        view.rerender(<>{false}{target}</>);
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Target Output' }));
    });

    it('omits Build by hand and its mention in the sentence when onBuildByHand is omitted', () => {
        show(<IntroCard onPaste={vi.fn()} onTryExample={vi.fn()} onBuildInLayout={vi.fn()} onDismiss={vi.fn()} />);
        expect(screen.queryByRole('button', { name: 'Build by hand' })).toBeNull();
        expect(document.getElementById('intro-card')!.textContent).not.toContain('Build by hand');
        expect(screen.getByRole('button', { name: 'Build in the Layout view' })).toBeTruthy();
    });
});
