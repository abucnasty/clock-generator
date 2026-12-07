import { describe, expect, it } from 'vitest';
import { BLUEPRINT_PROMPTS } from './blueprintPaste';
import { PASTE_DIALOG, PASTE_PROMPTS } from './wayIn';

describe('the words of the paste dialog', () => {
    const words = [...Object.values(PASTE_PROMPTS).map((prompt) => prompt.text), PASTE_DIALOG.boxLabel];

    it('name a blueprint, not the Sidecar, a mod or an export', () => {
        for (const text of words) {
            expect(text).not.toContain('Sidecar');
            expect(text).not.toMatch(/\bmod\b/);
            expect(text).not.toContain('export');
        }
    });

    it('call the box by what goes in it', () => {
        expect(PASTE_DIALOG.boxLabel).toBe('Paste the blueprint here');
    });

    it('say the same of a clipboard that is no JSON as of one that is no blueprint', () => {
        expect(PASTE_PROMPTS['not-json'].text).toBe(BLUEPRINT_PROMPTS['not-a-blueprint'].text);
    });
});
