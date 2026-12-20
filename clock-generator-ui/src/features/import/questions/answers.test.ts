import type { ImportInputs } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { withoutAnswer, withoutAnswers, withoutBoundaryAnswers } from './answers';

const ANSWERS: ImportInputs['answers'] = {
    'lane-item:10:1': { name: 'iron-plate', quality: 'rare' },
    'lane-export:10:2': '7.5',
    'lane-supply:14:1': '12',
    'drill:3': { name: 'copper-ore', quality: 'normal' },
};

describe('the answers of a pasted blueprint', () => {
    it('drops only the stale keys, so every other answer is still sent with its quality', () => {
        expect(withoutAnswer(ANSWERS, 'drill:3')).toEqual({
            'lane-item:10:1': { name: 'iron-plate', quality: 'rare' }, 'lane-export:10:2': '7.5', 'lane-supply:14:1': '12',
        });
        expect(withoutAnswers(ANSWERS, ['lane-export:10:2', 'missing'])).toEqual({
            'lane-item:10:1': { name: 'iron-plate', quality: 'rare' }, 'lane-supply:14:1': '12', 'drill:3': { name: 'copper-ore', quality: 'normal' },
        });
        expect(withoutAnswers(ANSWERS, [])).toEqual(ANSWERS);
    });

    it('forgets the export and supply of a cut lane on a new selection, never an item answer', () => {
        expect(withoutBoundaryAnswers(ANSWERS)).toEqual({
            'lane-item:10:1': { name: 'iron-plate', quality: 'rare' }, 'drill:3': { name: 'copper-ore', quality: 'normal' },
        });
    });
});
