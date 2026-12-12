// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import type { CSSProperties } from 'react';
import { expect, it, vi } from 'vitest';
import { TickScrubberRuler } from './TickScrubberRuler';

const slider = () => screen.getByRole('slider', { name: 'Playhead tick scrubber' });

it('keeps pointer moves within the domain at pointerdown until that pointer stops', () => {
    const onSeek = vi.fn();
    const view = render(<TickScrubberRuler domain={{ start: 40, end: 60 }} tick={40} onSeek={onSeek} />);
    const ruler = slider();
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 0, 200, 38));
    const capture = vi.fn();
    Object.defineProperty(ruler, 'setPointerCapture', { value: capture });
    const move = (clientX: number, pointerId = 7) => fireEvent.pointerMove(ruler, { pointerId, clientX });

    fireEvent.pointerDown(ruler, { button: 2, pointerId: 7, clientX: 400 });
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 7, clientX: 400 });
    expect(capture).toHaveBeenCalledWith(7);
    view.rerender(<TickScrubberRuler domain={{ start: 60, end: 80 }} tick={60} onSeek={onSeek} />);
    move(750);
    move(50);
    move(400, 8);
    fireEvent.pointerUp(ruler, { pointerId: 7 });
    move(400);
    expect(onSeek.mock.calls).toEqual([[50], [59], [40]]);

    fireEvent.pointerDown(ruler, { button: 0, pointerId: 7, clientX: 400 });
    fireEvent.pointerCancel(ruler, { pointerId: 7 });
    move(750);
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 7, clientX: 400 });
    fireEvent.lostPointerCapture(ruler, { pointerId: 7 });
    move(750);
    expect(onSeek.mock.calls.slice(3)).toEqual([[70], [70]]);
});

it('seeks with slider keys and stops handled keys from reaching a parent', () => {
    const onSeek = vi.fn();
    const parentKeyDown = vi.fn();
    const viewAt = (tick: number) => <div onKeyDown={parentKeyDown}>
        <TickScrubberRuler domain={{ start: 10, end: 30 }} tick={tick} onSeek={onSeek} />
    </div>;
    const view = render(viewAt(15));
    const ruler = slider();
    expect(ruler.tabIndex).toBe(0);
    expect(ruler.getAttribute('aria-valuemin')).toBe('10');
    expect(ruler.getAttribute('aria-valuemax')).toBe('29');
    expect(ruler.getAttribute('aria-valuenow')).toBe('15');
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']) {
        expect(fireEvent.keyDown(ruler, { key })).toBe(false);
    }
    view.rerender(viewAt(29));
    fireEvent.keyDown(ruler, { key: 'ArrowRight' });
    expect(onSeek.mock.calls).toEqual([[16], [14], [16], [14], [25], [10], [10], [29], [29]]);
    expect(parentKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(ruler, { key: 'Tab' });
    expect(parentKeyDown).toHaveBeenCalledOnce();
});

it('draws the tick pill and keylined playhead above the profile and opaque track', () => {
    const colors = { '--studio-ruler': '#123456', '--studio-control': '#234567', '--studio-accent': '#345678', '--studio-on-accent': '#456789' } as CSSProperties;
    const { container } = render(<div style={colors}>
        <TickScrubberRuler domain={{ start: 0, end: 80 }} tick={23} onSeek={() => {}}
            profile={<span>Enable profile</span>} leftControls={<button>Previous change</button>} rightSlot={<span>Notes</span>} />
    </div>);
    const ruler = slider();
    const playhead = getComputedStyle(container.querySelector('[data-playhead-line]')!);
    const track = getComputedStyle(container.querySelector('[data-scrubber-track]')!);
    const pill = container.querySelector('[data-tick-pill]')!;
    expect(getComputedStyle(ruler).height).toBe('52px');
    expect(getComputedStyle(ruler.parentElement!).backgroundColor).toBe('#123456');
    expect(track.height).toBe('2px');
    expect(track.backgroundColor).toBe('#234567');
    expect(playhead.borderLeft).toBe('2px solid #345678');
    expect(playhead.boxShadow).toBe('0 0 0 1px #456789');
    expect(playhead.top).toBe('18px');
    expect(pill.textContent).toBe('t=23');
    expect(getComputedStyle(pill).fontSize).toBe('12px');
    expect(getComputedStyle(pill).top).toBe('18px');
    expect(getComputedStyle(screen.getByText('20')).fontSize).toBe('11px');
    expect(getComputedStyle(screen.getByText('0.33s')).fontSize).toBe('11px');
    expect(ruler.contains(screen.getByText('Enable profile'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Previous change' })).toBeDefined();
    expect(screen.getByText('Notes')).toBeDefined();
});

it('has a finite stationary playhead for an empty standalone domain', () => {
    const onSeek = vi.fn();
    const { container } = render(<TickScrubberRuler domain={{ start: 12, end: 12 }} tick={100} onSeek={onSeek} />);
    expect(getComputedStyle(slider()).height).toBe('38px');
    expect(slider().getAttribute('aria-valuemax')).toBe('12');
    expect(slider().getAttribute('aria-valuenow')).toBe('12');
    expect(getComputedStyle(container.querySelector('[data-playhead-line]')!).left).toBe('0%');
    expect(screen.queryByText(/^[\d.]+s$/)).toBeNull();
    fireEvent.keyDown(slider(), { key: 'End' });
    expect(onSeek).toHaveBeenCalledWith(12);
});
