// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { encodeBlueprintFileBrowser } from 'clock-generator/browser';
import { itemRef, recipeRef, type RecipeRef } from 'clock-generator/light';
import { expect, it } from 'vitest';
import { madeBuild, workerAnswerOf } from '@/test/madeBuild';
import type { SessionRow } from '@/utils/importSessionModel';
import { reviewSummariesOf, routeAnswersOf, useImportPicture } from './importPicture';

it('draws a machine again when its fixed recipe is chosen or changed, and keeps the drawing otherwise', () => {
    const foundry = { entity_number: 1, name: 'foundry', position: { x: 0.5, y: 0.5 }, control_behavior: { set_recipe: true } };
    const other = { entity_number: 2, name: 'foundry', position: { x: 7.5, y: 0.5 }, recipe: 'casting-steel' };
    const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [foundry, other], wires: [[1, 1, 2, 1]] } } as never);
    const answer = (recipe: RecipeRef | null) => workerAnswerOf(text, { circuit_recipes: { 1: recipe } });
    const { result, rerender } = renderHook(({ pasted }) => useImportPicture(pasted, text), { initialProps: { pasted: answer(null) } });
    const drawn = () => result.current.feed.machines.map(machine => machine.recipe?.name);
    expect(drawn()).toEqual(['casting-steel']);
    rerender({ pasted: answer(recipeRef('casting-steel')) });
    expect(drawn()).toEqual(['casting-steel', 'casting-steel']);
    expect(result.current.feed.not_clocked).toEqual([]);
    rerender({ pasted: answer(recipeRef('casting-iron')) });
    expect([...drawn()].sort()).toEqual(['casting-iron', 'casting-steel']);
    const kept = result.current;
    rerender({ pasted: answer(recipeRef('casting-iron')) });
    expect(result.current).toBe(kept);
});

it('draws a drill as left out once the answer to its ore leaves it out', () => {
    const drill = { entity_number: 1, name: 'electric-mining-drill', position: { x: 1.5, y: 4.5 } };
    const target = { entity_number: 2, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } };
    const clocked = { entity_number: 3, name: 'assembling-machine-2', position: { x: 11.5, y: 1.5 }, recipe: 'iron-gear-wheel' };
    const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [drill, target, clocked] } } as never);
    const { result, rerender } = renderHook(({ pasted }) => useImportPicture(pasted, text), { initialProps: { pasted: workerAnswerOf(text) } });
    expect(result.current.feed.left_out_drills).toEqual([]);
    rerender({ pasted: workerAnswerOf(text, { answers: { 'drill-ore:1': itemRef('iron-ore') } }) });
    expect(result.current.feed.left_out_drills).toMatchObject([{ entity_number: 1, words: 'left out: what it drops into is left out.' }]);
});

it('counts a part of a section in groups, or in copies where the section is made of copies', () => {
    const pasted = madeBuild({ selection: [73] });
    const scopeOf = (copies?: number) => reviewSummariesOf({ pasted: { ...pasted, parts: pasted.parts.map(part => ({ ...part, copies })) },
        itemLabel: item => item.name, profile: 'All research', filter_checks: 0, scope_stop: null })[0].text;
    expect(scopeOf()).toBe('Section 1, 1 of 4 groups');
    expect(scopeOf(4)).toBe('Section 1, 1 of 4 copies');
});

it('tells a lane that waits for its answer from one that holds nothing', () => {
    const pasted = madeBuild();
    const line = pasted.layout.lines[0];
    const row = (lane: 1 | 2, value: SessionRow['value']) => ({ key: `lane-item:${line.first}:${lane}`, kind: 'lane-item', lane, subject: { kind: 'belt', place: line.place, first: line.first }, value }) as SessionRow;
    const lanesOf = (second: SessionRow['value']) => routeAnswersOf([row(1, itemRef('stone')), row(2, second)], pasted as never, [line]).get(line.first)?.lanes;
    expect(lanesOf(undefined)).toEqual([itemRef('stone'), 'open']);
    expect(lanesOf(null)).toEqual([itemRef('stone'), null]);
});
