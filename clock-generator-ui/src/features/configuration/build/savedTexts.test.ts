import { expect, it } from 'vitest';
import { savedTexts } from './savedTexts';

const layout = (copies: number) => JSON.stringify({ format: '3.0', setpoint: { item: null, items_per_second: 1, copies }, entities: [] });
const before_layout_view = JSON.stringify({ format: 2, setpoint: {} });

function storageWith(saved: Record<string, string>) {
    const texts = new Map(Object.entries(saved));
    return {
        texts,
        readBuild: (id: string) => texts.get(id) ?? null,
        saveBuild: (id: string, text: string) => { texts.set(id, text); return 'written' as const; },
        removeBuild: (id: string) => { texts.delete(id); },
    };
}

it('takes its own write back, and not a text that another tab saved since', () => {
    const storage = storageWith({ a: layout(1) });
    const saved = savedTexts(storage);
    saved.noteOpen('a', layout(1));
    expect(saved.write('a', layout(2))).toBe('written');
    saved.takeBack('a', layout(1));
    expect(storage.texts.get('a')).toBe(layout(1));
    saved.write('a', layout(3));
    storage.texts.set('a', before_layout_view);
    saved.takeBack('a', layout(1));
    expect(storage.texts.get('a')).toBe(before_layout_view);
});

it('may write again over the text that it took its write back to', () => {
    const storage = storageWith({ a: layout(1) });
    const saved = savedTexts(storage);
    saved.noteOpen('a', layout(1));
    saved.write('a', layout(2));
    saved.takeBack('a', null);
    storage.texts.set('a', layout(1));
    expect(saved.write('a', layout(4))).toBe('written');
});

it('takes out only a text that is refused, and puts one back only to an empty key', () => {
    const storage = storageWith({ opens: layout(1), old: before_layout_view });
    const saved = savedTexts(storage);
    saved.noteOpen('opens', layout(1));
    expect(saved.removeRefused('opens')).toBeNull();
    expect(storage.texts.get('opens')).toBe(layout(1));
    expect(saved.removeRefused('old')).toBe(before_layout_view);
    expect(saved.putBack('old', 'opens', before_layout_view)).toBe('taken');
    expect(storage.texts.get('opens')).toBe(layout(1));
    expect(saved.putBack('old', 'old', before_layout_view)).toBe('written');
    expect(storage.texts.get('old')).toBe(before_layout_view);
});
