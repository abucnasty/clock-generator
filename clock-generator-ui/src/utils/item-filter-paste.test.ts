import { expect, it } from 'vitest';
import { IMPORT_CAUSE_WORDS } from './blueprintPaste';

it('names the item and quality of an unsupported comparator in English', () => {
    const label = ((item: { name: string; quality: string }) => item.quality === 'uncommon'
        && item.name === 'iron-plate' ? 'Uncommon iron plate' : String(item)) as unknown as Parameters<typeof IMPORT_CAUSE_WORDS.paste>[1];
    const message = IMPORT_CAUSE_WORDS.paste({
        code: 'filter-comparator', entity_number: 1, index: 1, item: 'iron-plate', quality: 'uncommon',
        mode: 'whitelist', comparator: '≥',
    }, label);
    expect(message).toContain('Uncommon iron plate');
    expect(message).not.toContain('iron-plate/uncommon');
});
