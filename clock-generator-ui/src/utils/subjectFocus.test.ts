// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { focusSubject } from './subjectFocus';

afterEach(() => { document.body.innerHTML = ''; });

/** A dialog with the subject's heading and a field, and a popover's field outside it, as a portal puts it */
function page() {
    document.body.innerHTML = `
        <div class="MuiDialog-container" tabindex="-1"><div role="dialog" tabindex="-1"><h3 id="subject" tabindex="-1">Belt 1</h3><input aria-label="Copies"></div></div>
        <div class="MuiPopover-root"><input aria-label="Search"></div>
        <button>Continue</button>`;
    const by = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    return { container: by('.MuiDialog-container'), dialog: by('[role="dialog"]'), heading: by('#subject'), copies: by('[aria-label="Copies"]'),
        search: by('[aria-label="Search"]'), behind: by('body > button') };
}

it('focuses the heading where the dialog, its container (where its focus trap starts), the page behind or nothing holds the focus', () => {
    const { container, dialog, heading, behind } = page();
    focusSubject('subject');
    expect(document.activeElement).toBe(heading);
    for (const element of [dialog, container, behind]) {
        element.focus();
        focusSubject('subject');
        expect(document.activeElement).toBe(heading);
    }
});

it('leaves the focus on a control the user took in the dialog', () => {
    const { copies } = page();
    copies.focus();
    focusSubject('subject');
    expect(document.activeElement).toBe(copies);
});

it('leaves the focus in a picker opened over the dialog before it finished opening', () => {
    const { search } = page();
    search.focus();
    focusSubject('subject');
    expect(document.activeElement).toBe(search);
});
