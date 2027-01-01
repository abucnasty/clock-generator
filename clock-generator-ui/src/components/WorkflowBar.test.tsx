// @vitest-environment happy-dom
import { fireEvent, screen, waitForElementToBeRemoved } from '@testing-library/react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { pageWidth, show } from '../test/fixtures';
import { buildValidationIssues, isRefused } from '../utils/buildValidation';
import { CHECK_TEXT } from '../utils/checkThenGenerate';
import { PROBLEM_TEXT } from '../utils/firstProblem';
import { COPY_CURRENT_BEST_LABEL, COPY_CURRENT_BEST_TOOLTIP } from '../utils/rateWarning';
import { GenerationProvider, type GenerationState } from '@/features/generation';
import { WorkflowBar } from './WorkflowBar';

const opening = "No clock can hold this build's target:";
const problem = 'Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build. Lower the target.';
const none = { field_problems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 1 }], chest_issues: [], coverageText: () => '' };

/** The bar as the page gives it, for the problems the last check found (none while the build has changed since) */
function bar(failure?: Parameters<typeof buildValidationIssues>[0]['failure'], onGenerate = vi.fn()) {
    const problems = buildValidationIssues({ ...none, failure }).filter(issue => issue.blocks_generation);
    const props: BarProps = { view: 'configure', onViewChange: vi.fn(), is_loading: false, generation_failed: false,
        progress_store: { get: () => null, set: vi.fn(), subscribe: () => () => undefined }, onGenerate, onCheckOnly: vi.fn(),
        primary_action: 'generate', busy: false, checking: null, check_status: failure ? 'invalid' : 'none',
        checked_for_generate: true, chip: null, blueprint_string: null, selected_label: null, selected_line: null, selected_id: null,
        selection_quiet: false, rate_warning: null, copy_label: 'Copy blueprint', stale_for: null, copied: false, onCopy: vi.fn(),
        problems, refused: isRefused(problems), note: null, start_here: false, onGoToProblem: vi.fn(), running: false, onCancel: vi.fn(),
        last_stop: null, restored_id: 0, pick_gone: null, identity: null, entry_action: null, menu: null };
    return props;
}

type Action = () => void;
type BarProps = Parameters<typeof WorkflowBar>[0] & GenerationState
    & { onGenerate: Action; onCheckOnly: Action; onCopy: Action; onGoToProblem: (problem: GenerationState['note'] & object) => void; onCancel: Action };

/** The bar inside the provider the page puts around it, from one flat set of props */
function Bar({ identity, entry_action, menu, setpoint_summary, hide_start_note, build_state, view, onViewChange,
    onGenerate, onCheckOnly, onCopy, onGoToProblem, onCancel, ...state }: BarProps) {
    return (
        <GenerationProvider state={state} actions={{ generate: onGenerate, checkOnly: onCheckOnly, copy: onCopy, goToProblem: onGoToProblem, cancel: onCancel }}>
            <WorkflowBar {...{ identity, entry_action, menu, setpoint_summary, hide_start_note, build_state, view, onViewChange }} />
        </GenerationProvider>
    );
}

const refusal = { message: `${opening} ${problem}`, diagnostics: [{ kind: 'refusal' as const, opening, problems: [problem, problem + ' '] }] };

it('hides the start note alongside the introduction and keeps action tooltips', async () => {
    const note = { text: 'Paste a blueprint, try an example, or enter a build', target: null };
    const props = { ...bar(), note, start_here: true };
    const { container, rerender, user } = show(<Bar {...props} />);
    expect(container.querySelector('#workflow-block-reason')?.textContent).toBe(note.text);

    // Pass the new option through props so this test can run against the original bar.
    const hide_start_note = { hide_start_note: true };
    rerender(<Bar {...props} {...hide_start_note} />);
    expect(container.querySelector('#workflow-block-reason')).toBeNull();
    for (const name of [CHECK_TEXT.checkOnly, CHECK_TEXT.generate]) {
        const button = screen.getByText(name).closest('button')!;
        await user.hover(button.parentElement!);
        expect((await screen.findByRole('tooltip')).textContent).toBe(note.text);
        await user.unhover(button.parentElement!);
        await waitForElementToBeRemoved(() => screen.queryByRole('tooltip'));
    }

    const problem_note = { text: 'Choose a target output', target: { kind: 'target-item' } } as const;
    rerender(<Bar {...props} note={problem_note} start_here={false} {...hide_start_note} />);
    expect(container.querySelector('#workflow-block-reason')?.textContent).toBe(problem_note.text);
});

it('turns Generate off while the build is refused, says why, and counts each problem', async () => {
    const onGenerate = vi.fn();
    const { user } = show(<Bar {...bar(refusal, onGenerate)} />);
    const generate = screen.getByRole('button', { name: 'Generate' });
    expect((generate as HTMLButtonElement).disabled).toBe(true);
    // the count chip is what it is described by
    expect(generate.getAttribute('aria-describedby')).toBe(screen.getByText('2 check errors').closest('[id]')?.id);
    await user.hover(generate.parentElement!);
    expect(await screen.findByText(CHECK_TEXT.generateRefusedTooltip)).toBeDefined();
    fireEvent.click(generate);
    expect(onGenerate).not.toHaveBeenCalled();
});

it('says why Generate is off for a rate over capacity, and points at the error count', async () => {
    const problems = buildValidationIssues({ ...none,
        field_problems: [{ text: PROBLEM_TEXT.rateAboveMax(240), target: { kind: 'target-rate' } }] });
    const { user } = show(<Bar {...bar()} problems={problems} invalid_rate />);
    const generate = screen.getByRole('button', { name: 'Generate' });
    expect((generate as HTMLButtonElement).disabled).toBe(true);
    expect(generate.getAttribute('aria-describedby')).toBe(screen.getByText('1 check error').closest('[id]')?.id);
    await user.hover(generate.parentElement!);
    expect((await screen.findByRole('tooltip')).textContent).toBe(CHECK_TEXT.generateRefusedTooltip);
});

it('turns Generate on again once the build has changed and the refusal is gone', async () => {
    const onGenerate = vi.fn();
    const view = show(<Bar {...bar(refusal, onGenerate)} />);
    expect((screen.getByRole('button', { name: 'Generate' }) as HTMLButtonElement).disabled).toBe(true);
    // an edit makes the last check out of date: the page then hands over no failure
    view.rerender(<Bar {...bar(undefined, onGenerate)} />);
    const generate = screen.getByRole('button', { name: 'Generate' }) as HTMLButtonElement;
    expect(generate.disabled).toBe(false);
    expect(generate.getAttribute('aria-describedby')).toBeNull();
    await view.user.click(generate);
    expect(onGenerate).toHaveBeenCalledOnce();
});

it("does not open Copy's warning for the pointer it comes in under or the focus the bar moves to it; the player's move and focus open it", async () => {
    const warning = 'This clock has no recovery: the build does not go back to its rate by itself.';
    const props = bar();
    const view = show(<Bar {...props} />);
    // Generate turns off while the run goes, which drops the focus to the page; the bar moves it to Cancel
    view.rerender(<Bar {...props} running is_loading busy />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CHECK_TEXT.cancel }));
    // the run ends with a clock that warns: Cancel goes, and the bar moves the focus to Copy
    view.rerender(<Bar {...props} primary_action="copy-bar" blueprint_string="0eNq" rate_warning={warning} />);
    const copy = screen.getByRole('button', { name: 'Copy blueprint' });
    expect(document.activeElement).toBe(copy);
    // Copy came in under a pointer that rests where Generate was: the browser gives a mouseover and no move
    fireEvent.mouseOver(copy);
    // a tap gives a touch pointer move and a mouse move: a touch opens it only when held
    fireEvent.pointerMove(copy, { pointerType: 'touch' });
    fireEvent.mouseMove(copy);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseLeave(copy);
    // the player's move over Copy opens it, and leaving closes it
    await view.user.hover(copy);
    expect((await screen.findByRole('tooltip')).textContent).toContain(warning);
    await view.user.unhover(copy);
    await waitForElementToBeRemoved(() => screen.queryByRole('tooltip'));
    // the player's own focus opens it
    await view.user.tab({ shift: true });
    await view.user.tab();
    expect(document.activeElement).toBe(copy);
    expect((await screen.findByRole('tooltip')).textContent).toContain(warning);
});

it('leaves Generate on for the other blocking errors, which it goes to instead', () => {
    const field_error = { message: 'x', diagnostics: [{ kind: 'field' as const, path: ['setpoint', 'item'], message: 'Required' }] };
    show(<Bar {...bar(field_error)} />);
    expect((screen.getByRole('button', { name: 'Generate' }) as HTMLButtonElement).disabled).toBe(false);
});

it('disables Check and Generate after a checked form acquires an invalid rate', () => {
    const props = bar();
    const view = show(<Bar {...props} check_status="valid" />);
    view.rerender(<Bar {...props} invalid_rate />);
    for (const name of [CHECK_TEXT.checkOnly, CHECK_TEXT.generate]) {
        const button = screen.getByText(name).closest('button')!;
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
    }
    expect(props.onCheckOnly).not.toHaveBeenCalled();
    expect(props.onGenerate).not.toHaveBeenCalled();
});

it('offers the setpoint in Results as a way back to Configure', async () => {
    pageWidth(1366);
    onTestFinished(() => pageWidth(1024));
    const props = bar();
    const setpoint_summary = { setpoint_summary: 'Molten iron · 75 fluid/s' };
    const { user, rerender } = show(<Bar {...props} {...setpoint_summary} view="results" />);
    const pill = screen.getByRole('button', { name: /Molten iron · 75 fluid\/s/ });
    await user.click(pill);
    expect(props.onViewChange).toHaveBeenCalledWith('configure');
    rerender(<Bar {...props} {...setpoint_summary} view="configure" />);
    expect(screen.queryByText(setpoint_summary.setpoint_summary)).toBeNull();
});

it('shows the current-best tooltip only while Copy is copying the current best clock', async () => {
    const props = { ...bar(), is_loading: true, running: true, blueprint_string: '0eNq' };
    const view = show(<Bar {...props} copy_label={COPY_CURRENT_BEST_LABEL} />);
    const copy_best = screen.getByRole('button', { name: COPY_CURRENT_BEST_LABEL });
    await view.user.hover(copy_best);
    expect((await screen.findByRole('tooltip')).textContent).toBe(COPY_CURRENT_BEST_TOOLTIP);
    await view.user.unhover(copy_best);
    await waitForElementToBeRemoved(() => screen.queryByRole('tooltip'));

    view.rerender(<Bar {...props} copy_label="Copy blueprint" />);
    const copy_chosen = screen.getByRole('button', { name: 'Copy blueprint' });
    await view.user.hover(copy_chosen);
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(screen.queryByRole('tooltip')).toBeNull();
});

it('disables Check only and Generate immediately during an incoming load, explains why to screen readers, and announces once when visible', () => {
    const props = { ...bar(), build_state: <span data-testid="layout-ready">Ready</span> };
    const view = show(<Bar {...props} incoming_loading incoming_loading_visible={false} />);

    for (const name of [CHECK_TEXT.checkOnly, CHECK_TEXT.generate]) {
        const button = screen.getByText(name).closest('button')!;
        expect(button.disabled).toBe(true);
        const ids = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
        expect(ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ')).toContain(CHECK_TEXT.loadingBuildTooltip);
    }
    // Before the flicker delay passes, no visible status badge appears yet, nothing is announced, and layout state does not jump
    expect(document.querySelector('[data-incoming-load-status]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(view.announce).not.toHaveBeenCalled();
    expect(screen.getByTestId('layout-ready')).toBeTruthy();

    // Once visible, the toolbar shows Loading build… without a conditional role="status" and announces once
    view.rerender(<Bar {...props} incoming_loading incoming_loading_visible />);
    const status = document.querySelector('[data-incoming-load-status]');
    expect(status?.textContent).toContain(CHECK_TEXT.loadingBuild);
    expect(screen.queryByRole('status')).toBeNull();
    expect(view.announce).toHaveBeenCalledTimes(1);
    expect(view.announce).toHaveBeenCalledWith(CHECK_TEXT.loadingBuild);
    expect(screen.queryByTestId('layout-ready')).toBeNull();

    // Staying visible across rerenders does not repeat the announcement; a second shown load announces once again
    view.rerender(<Bar {...props} incoming_loading incoming_loading_visible />);
    expect(view.announce).toHaveBeenCalledTimes(1);
    view.rerender(<Bar {...props} incoming_loading={false} incoming_loading_visible={false} />);
    view.rerender(<Bar {...props} incoming_loading incoming_loading_visible />);
    expect(view.announce).toHaveBeenCalledTimes(2);
});
