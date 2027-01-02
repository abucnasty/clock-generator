// @vitest-environment happy-dom
import { act, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { EMPTY_START_ATTRIBUTE, SETPOINT_HEADING_ID } from '../utils/introCard';
import { INTRO_BUTTONS } from '../utils/wayIn';
import { IntroCard } from './IntroCard';

function showCard() {
    const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onDismiss: vi.fn() };
    return { ...show(<IntroCard {...handlers} />), ...handlers };
}

describe('the introduction card', () => {

    it('sends each button to its own handler, and Hide to onDismiss', async () => {
        const { user, onPaste, onTryExample, onBuildByHand, onDismiss } = showCard();
        await user.click(screen.getByRole('button', { name: 'Paste from Factorio' }));
        await user.click(screen.getByRole('button', { name: 'Try an example' }));
        await user.click(screen.getByRole('button', { name: 'Build by hand' }));
        expect(screen.queryByRole('button', { name: 'Build in the Layout view' })).toBeNull();
        expect(onPaste).toHaveBeenCalledTimes(1);
        expect(onTryExample).toHaveBeenCalledTimes(1);
        expect(onBuildByHand).toHaveBeenCalledTimes(1);
        expect(onDismiss).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Hide this introduction' }));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('omits the Build by hand button and sentence when onBuildByHand is omitted', async () => {
        const onPaste = vi.fn(), onTryExample = vi.fn(), onDismiss = vi.fn();
        const { user } = show(<IntroCard onPaste={onPaste} onTryExample={onTryExample} onDismiss={onDismiss} />);
        expect(screen.queryByRole('button', { name: 'Build by hand' })).toBeNull();
        expect(document.querySelector('#intro-card')?.textContent).not.toMatch(/build by hand/i);
        await user.click(screen.getByRole('button', { name: 'Paste from Factorio' }));
        await user.click(screen.getByRole('button', { name: 'Try an example' }));
        await user.click(screen.getByRole('button', { name: 'Hide this introduction' }));
        expect(onPaste).toHaveBeenCalledTimes(1);
        expect(onTryExample).toHaveBeenCalledTimes(1);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('moves focus to the setpoint item field, else empty start, else form heading when the focused card unmounts', () => {
        const handlers = { onPaste: vi.fn(), onTryExample: vi.fn(), onBuildByHand: vi.fn(), onDismiss: vi.fn() };
        const item = <input id={ELEMENT_IDS.targetItem} />;
        const first = show(<><IntroCard {...handlers} />{item}</>);
        const dismiss = screen.getByRole('button', { name: INTRO_BUTTONS.hide });
        act(() => dismiss.focus());
        first.rerender(<>{false}{item}</>);
        expect(document.activeElement).toBe(document.getElementById(ELEMENT_IDS.targetItem));
        first.unmount();

        const empty_start = <button {...{ [EMPTY_START_ATTRIBUTE]: '' }}>Assembling machine 3</button>;
        const second = show(<><IntroCard {...handlers} />{empty_start}</>);
        const dismiss2 = screen.getByRole('button', { name: INTRO_BUTTONS.hide });
        act(() => dismiss2.focus());
        second.rerender(<>{false}{empty_start}</>);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assembling machine 3' }));
        second.unmount();

        const target = <h2 id={SETPOINT_HEADING_ID} tabIndex={-1}>Target Output</h2>;
        const third = show(<><IntroCard {...handlers} />{target}</>);
        const dismiss3 = screen.getByRole('button', { name: INTRO_BUTTONS.hide });
        act(() => dismiss3.focus());
        third.rerender(<>{false}{target}</>);
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Target Output' }));
    });
});
