// @vitest-environment happy-dom
import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { SETPOINT_HEADING_ID } from '../utils/introCard';
import { INTRO_BUTTONS, INTRO_HEADING, INTRO_SENTENCE } from '../utils/wayIn';
import { IntroCard } from './IntroCard';

function showCard() {
    const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onDismiss: vi.fn() };
    return { ...show(<IntroCard {...handlers} />), ...handlers };
}

describe('the introduction card', () => {
    it('holds the heading, the sentence and the ways in', () => {
        const { container } = showCard();
        const card = screen.getByRole('region', { name: INTRO_HEADING });
        expect(card).toBe(container.querySelector('section#intro-card'));
        const heading = screen.getByRole('heading', { level: 2, name: INTRO_HEADING });
        expect(card.getAttribute('aria-labelledby')).toBe(heading.id);
        expect(card.querySelector('div[aria-hidden="true"] > svg')).not.toBeNull();
        expect(screen.getByText(INTRO_SENTENCE)).toBeTruthy();
        expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
            .toEqual([INTRO_BUTTONS.paste, INTRO_BUTTONS.example, INTRO_BUTTONS.byHand, INTRO_BUTTONS.hide]);
        expect(card.textContent).toBe(
            INTRO_HEADING + INTRO_SENTENCE + INTRO_BUTTONS.paste + INTRO_BUTTONS.example + INTRO_BUTTONS.byHand,
        );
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

    it('moves focus to Target Output when the focused card unmounts', () => {
        const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onDismiss: vi.fn() };
        const target = <h2 id={SETPOINT_HEADING_ID} tabIndex={-1}>Target Output</h2>;
        const view = show(<><IntroCard {...handlers} />{target}</>);
        const dismiss = screen.getByRole('button', { name: INTRO_BUTTONS.hide });
        act(() => dismiss.focus());
        expect(document.activeElement).toBe(dismiss);
        view.rerender(<>{false}{target}</>);
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Target Output' }));
    });
});
