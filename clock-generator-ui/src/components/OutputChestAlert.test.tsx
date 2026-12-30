// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { ChestType, itemRef } from 'clock-generator/light';
import { describe, expect, it, vi } from 'vitest';
import { belt, bufferChest, containerChest, infinityChest, inserter, machine, names, show } from '@/test/fixtures';
import { validationIssueElementId } from '@/utils/buildValidation';
import type { BeltFormData, ChestFormData, InserterFormData } from '@/utils/configForm/formData';
import { removalOf } from '@/utils/configForm/edits';
import { OutputChestAlert } from '@/components/OutputChestAlert';
import type { Suppliers } from '@/utils/inferInserterItems';
import type { RecipeLookup } from '@/worker/types';

describe("Output chest repairs", () => {
    const into = inserter(1, { sink: { type: 'chest', id: 7 } });
    const out = inserter(2, { source: { type: 'chest', id: 7 }, sink: { type: 'machine', id: 2 } });
    const alert = (chest: ChestFormData, inserters: InserterFormData[], { onSwitchType = vi.fn(), onEnableRemoval = vi.fn(), belts = [] as BeltFormData[] } = {}) =>
        <OutputChestAlert chests={[chest]} inserters={inserters} belts={belts} onSwitchType={onSwitchType} onEnableRemoval={onEnableRemoval} />;
    const iron_plate = names({ 'iron-plate': 'Iron plate' });
    const pictures = (scope: HTMLElement) => within(scope).getAllByRole('presentation', { hidden: true }).map(picture => picture.getAttribute('src'));

    it.each([
        { chest: bufferChest(7, { storage_size: 1, item_filter: { name: "iron-plate", quality: "normal" } }), name: 'Chest 7', text: 'No inserter takes iron plate out of this buffer chest.', icon: 'steel-chest' },
        { chest: containerChest(7, ChestType.CAR), name: 'Car 7', text: 'No inserter takes items out of this car.', icon: 'car' },
    ])('warns that $name at the end of a line can fill up, with its own icon, and switches it to an infinity chest', async ({ chest, name, text, icon }) => {
        const onSwitchType = vi.fn();
        const { user, container, rerender } = show(alert(chest, [into], { onSwitchType }), { names: iron_plate });
        expect(screen.getByRole('region', { name: 'Build check' })).toBeDefined();
        // advice in the page, not an interruption
        expect(screen.queryByRole('alert')).toBeNull();
        // named by what it is
        const issue = screen.getByRole('group', { name: `${name} can fill up and block output` });
        expect(within(issue).getByText(content => content.includes(text))).toBe(within(issue).getByText(/model output being taken away continuously\.$/));
        expect(pictures(issue)).toEqual([`/icons/${icon}.png`]);
        await user.click(within(issue).getByRole('button', { name: `Use infinity chest for ${name}` }));
        expect(onSwitchType).toHaveBeenCalledExactlyOnceWith(0, ChestType.INFINITY_CHEST, true);

        // nothing delivers to it, or it is between two inserters and holds the line: no warning
        for (const inserters of [[], [into, out]]) {
            rerender(alert(chest, inserters));
            expect(container.firstChild).toBeNull();
        }
    });

    it('offers to take the cargo out of a rocket silo, which stays a rocket silo', async () => {
        const silo = containerChest(7, ChestType.ROCKET_SILO);
        const onSwitchType = vi.fn(), onEnableRemoval = vi.fn();
        const { user, container, rerender } = show(alert(silo, [into], { onSwitchType, onEnableRemoval }));
        const issue = screen.getByRole('group', { name: 'Rocket silo 7 can fill up and block output' });
        expect(within(issue).getByText(/launches rockets, which the simulator does not model yet.*Turn on continuous cargo removal to clock the production alone\.$/)).toBeDefined();
        expect(pictures(issue)).toEqual(['/icons/rocket-silo.png']);
        await user.click(within(issue).getByRole('button', { name: 'Take cargo out continuously for Rocket silo 7' }));
        expect(onEnableRemoval).toHaveBeenCalledExactlyOnceWith(0);
        expect(onSwitchType).not.toHaveBeenCalled();

        rerender(alert({ ...silo, ...removalOf(silo) } as ChestFormData, [into]));
        expect(container.firstChild).toBeNull();
    });

    it('offers an infinity chest for a rocket silo that an inserter fills from a belt, whose cargo cannot be taken out yet', () => {
        const from_belt = inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 7 } });
        show(alert(containerChest(7, ChestType.ROCKET_SILO), [from_belt], { belts: [belt(1)] }));
        expect(screen.getByRole('button', { name: 'Use infinity chest for Rocket silo 7' })).toBeDefined();
    });

    describe('for a rocket silo, by what the build brings it', () => {
        const getRecipeInfo: RecipeLookup = ({ name, quality }) => name === 'rocket-part' ? { ingredients: [itemRef('low-density-structure', quality)], results: [itemRef(name, quality)] }
            : { ingredients: [], results: [itemRef(name, quality)] };
        const silo = containerChest(7, ChestType.ROCKET_SILO);
        const holding = (name: string) => infinityChest(1, { item_filter: [{ item_name: itemRef(name), request_count: 100 }] });
        const offered = (sources: Partial<Suppliers>, inserters: InserterFormData[], rocket_silo = silo) => {
            const suppliers: Suppliers = { machines: [], belts: [], chests: [], drills: [], getRecipeInfo, ...sources, inserters };
            const { unmount } = show(<OutputChestAlert chests={[rocket_silo]} inserters={inserters} belts={[]} suppliers={suppliers} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} />);
            const name = screen.getByRole('button').textContent;
            unmount();
            return name;
        };
        const from = (source: InserterFormData['source'], id = 1, sink = 7) => inserter(id, { source, sink: { type: 'chest', id: sink } });

        it('offers an infinity chest where it gets an ingredient of rocket parts', () => {
            const stock = holding('low-density-structure');
            expect(offered({ chests: [stock, silo] }, [from({ type: 'chest', id: 1 })])).toBe('Use infinity chest');
            expect(offered({ machines: [machine(2, { recipe: itemRef('low-density-structure') })], chests: [silo] }, [from({ type: 'machine', id: 2 })])).toBe('Use infinity chest');
            const car = containerChest(3, ChestType.CAR);
            expect(offered({ chests: [stock, car, silo] }, [from({ type: 'chest', id: 1 }, 1, 3), from({ type: 'chest', id: 3 }, 2)])).toBe('Use infinity chest');
        });

        it('offers to take the cargo out where it gets cargo alone', () => {
            expect(offered({ chests: [holding('iron-plate'), silo] }, [from({ type: 'chest', id: 1 })])).toBe('Take cargo out');
            // its rocket parts take ingredients of their own quality alone
            const rare = { ...silo, recipe_quality: 'rare' as const };
            expect(offered({ chests: [holding('low-density-structure'), rare] }, [from({ type: 'chest', id: 1 })], rare)).toBe('Take cargo out');
        });
    });

    it('offers an enable-removal fix on the existing infinity chest with its own icon', async () => {
        // left out, as in an imported build that lacks it
        const chest = infinityChest(7, { remove_unfiltered_items: undefined });
        const onEnableRemoval = vi.fn();
        const { user, container, rerender } = show(alert(chest, [into], { onEnableRemoval }));
        const issue = screen.getByRole('group', { name: 'Chest 7 needs output removal enabled' });
        // the target a link to the issue moves the focus to
        expect(document.getElementById(validationIssueElementId('chest:7:removal-disabled'))).toBe(issue);
        expect(within(issue).getByText(/^An inserter already delivers to this infinity chest/)).toBeDefined();
        expect(pictures(issue)).toEqual(['/icons/infinity-chest.png']);
        await user.click(within(issue).getByRole('button', { name: 'Enable Remove unfiltered items for Chest 7' }));
        expect(onEnableRemoval).toHaveBeenCalledExactlyOnceWith(0);

        rerender(alert({ ...chest, remove_unfiltered_items: true }, [into]));
        expect(container.firstChild).toBeNull();
    });

    it('warns that an infinity chest a belt pickup fills can fill up, and offers no removal', () => {
        const chest = infinityChest(7, { remove_unfiltered_items: false });
        const from_belt = inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 7 } });
        const { container, rerender } = show(alert(chest, [from_belt], { belts: [belt(1)] }), { names: iron_plate });
        const issue = screen.getByRole('group', { name: 'Chest 7 can fill up and block output' });
        expect(within(issue).getByText(content => content.includes('No inserter takes iron plate out of this infinity chest.'))).toBeDefined();
        expect(within(issue).queryByRole('button')).toBeNull();
        expect(screen.queryByRole('group', { name: 'Chest 7 needs output removal enabled' })).toBeNull();
        rerender(alert(chest, [from_belt, out], { belts: [belt(1)] }));
        expect(container.firstChild).toBeNull();
    });
});
