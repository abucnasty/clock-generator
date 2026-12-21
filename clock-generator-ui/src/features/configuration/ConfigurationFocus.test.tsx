// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { belt, infinityChest, inserter, machine, show } from '@/test/fixtures';
import { InsertersForm } from './editor/inserters/InsertersForm';
import { BeltsForm } from './editor/belts/BeltsForm';
import { ConfigurationFocusContext, useConfigurationFocus } from './useConfigurationFocus';
import { configurationActions, configured } from '@/test/configured';

const first = inserter(1, { source: { type: 'belt', id: 1 } });
const second = inserter(2);
const input = belt();
// made once: each render of the List keeps the same commands, as the page does
const actions = configurationActions();

function List({ revision = 1, rows = [first, second], visible = true }) {
    const { context, onDiagramEnter, onDiagramExited } = useConfigurationFocus('build', revision, visible ? 'all' : null);
    const { requestFocus } = context;
    return <ConfigurationFocusContext value={context}>
        <button onClick={onDiagramEnter}>Fullscreen</button>
        <div onTransitionEnd={onDiagramExited}>Released</div>
        <button onClick={() => requestFocus(first._uuid, 'source')}>Edit</button>
        <button onClick={() => requestFocus(first._uuid, 'pickup')}>Pickup</button>
        <button onClick={() => requestFocus(second._uuid, 'filters')}>Review</button>
        <button onClick={() => requestFocus(input._uuid, 'belt')}>Fill lane</button>
        {configured(<>
            {visible && <InsertersForm inserters={rows} machines={[machine()]} belts={[input]} chests={[infinityChest()]}
                item_names={[]} getRecipeInfo={() => null} />}
            <BeltsForm belts={[input]} inserters={rows} item_names={[]} />
        </>, { actions })}
    </ConfigurationFocusContext>;
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] }); });
afterEach(() => { vi.useRealTimers(); });
const frame = () => act(() => { vi.advanceTimersToNextFrame(); });
const click = (name: string) => fireEvent.click(screen.getByText(name));

it('opens pickup details after release and consumes focus once', () => {
    show(<List />);
    click('Fullscreen');
    click('Pickup');
    frame();
    expect(screen.queryByLabelText('Picks up from, Inserter 1')).toBeNull();
    // A transition callback is not a new user action.
    fireEvent.transitionEnd(screen.getByText('Released'));
    frame();
    expect(document.activeElement).toBe(screen.getByLabelText('Picks up from, Inserter 1'));
    const other = screen.getByLabelText('Destination, Inserter 2');
    act(() => other.focus());
    frame();
    expect(document.activeElement).toBe(other);
});

it('addresses the original row by UUID even after its number changes', () => {
    const { rerender } = show(<List />);
    click('Edit');
    rerender(<List rows={[{ ...second, id: 1 }, { ...first, id: 2 }]} />);
    frame();
    expect(document.activeElement).toBe(screen.getByLabelText('Source, Inserter 2'));
});

it('the newest request wins for first filter and belt type', () => {
    show(<List />);
    click('Edit');
    click('Review');
    frame();
    const slots = screen.getAllByRole('group', { name: 'Inserter filter slots' });
    expect(document.activeElement).toBe(within(slots[1]).getAllByRole('button')[0]);
    click('Fill lane');
    frame();
    expect(document.activeElement).toBe(screen.getByLabelText('Belt type, Belt 1'));
});

it.each(['revision', 'replacement', 'closed', 'pointer', 'keyboard'])('drops obsolete focus on %s', reason => {
    const { rerender } = show(<List />);
    click('Edit');
    if (reason === 'revision') rerender(<List revision={2} />);
    if (reason === 'replacement') rerender(<List rows={[{ ...first, _uuid: 'other' }, second]} />);
    if (reason === 'closed') {
        rerender(<List visible={false} />);
        rerender(<List />);
    }
    if (reason === 'pointer') fireEvent.pointerDown(screen.getByLabelText('Destination, Inserter 2'));
    if (reason === 'keyboard') fireEvent.keyDown(document.body, { key: 'Tab' });
    frame();
    expect(document.activeElement).not.toBe(screen.getByLabelText('Source, Inserter 1'));
});

it.each(['unchanged', 'replaced', 'interrupted'])('focus after Add follows the committed inserter when %s', reason => {
    const { rerender } = show(<List />);
    fireEvent.click(screen.getAllByText('Add Inserter')[0]);
    const third = inserter(3);
    rerender(<List rows={[first, second, third]} />);
    if (reason === 'replaced') rerender(<List rows={[first, second, { ...third, _uuid: 'other' }]} />);
    if (reason === 'interrupted') fireEvent.keyDown(document.body, { key: 'Tab' });
    frame();
    expect(document.activeElement === screen.getByLabelText('Source, Inserter 3')).toBe(reason === 'unchanged');
});
