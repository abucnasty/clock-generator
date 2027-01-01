---
$schema: urn:oasis:names:tc:dita:xsd:task.xsd
id: build-in-the-layout-view
---

# Build and edit in the Layout view

In the Layout view you put machines, inserters, belts and chests on a grid, as in the game. The site finds from their
positions what each inserter takes and where it puts it.

## Before you start

- You know the research of your game. The site uses it for the values of the machines, inserters and belts.
- You have a wide screen. On a phone you cannot put, move or draw entities. You can change their settings,
  answer questions and make a clock.

## Start a build

1. Click the name of the open build. The menu **Your builds** opens.

2. Click **New build**.

   An empty grid opens. A named build, a changed form, or a grid with entities or a setpoint item stays in **Your builds**. Otherwise, the new grid takes its place and **Undo** brings the old build back. An unchanged empty build of the Layout view stays open and shows its grid.

   To start with an example, click **Try an example…** in the ⋮ menu and choose **Layout view**. To start with a blueprint, see
   [Edit a pasted blueprint in the Layout view](edit-in-the-layout-view.md).

3. In **Research**, choose the research of your game.

## Put entities on the grid

1. In the row below **Add entity**, click a group, then the entity.

   On an empty grid the row is open. If you do not see it, click **Add entity**.

   The entity is in your hand. The picture shows if it can go on the square below the pointer. For an inserter it also
   shows what the inserter takes from and gives to.

2. Press **R** to turn it. An arrow shows the direction.

3. Click a square to put the entity there.

   Your hand is then empty, and the entity is selected. To put more of the same entity, hold **Shift** and click each square. Then
   press **Escape** to put it away.

   A belt or an underground belt stays in your hand. For an underground belt, click the entrance, then the exit. Press **Escape** to
   put it away.

4. To draw a belt, choose a belt in the same row. Then hold the mouse button and drag.

   The belt makes its corners. Where something is in its way, it goes below it with an underground belt.

5. Press **Escape** to put the belt away.

6. Click a machine and choose its **Recipe** in the panel at the left. Do this for each machine.

7. Click **Back** above the settings of the machine.

   The panel then shows the setpoint and the list of entities.

8. Above the list, set **Items per Second** and **Copies**. Make sure that the item is the one that your build makes.

   The first recipe that you choose sets the item.

## Change the build

1. Click an entity to select it.

   To add more, hold **Shift** and click each one. To select all entities in a box, hold **Shift** and drag.

   To go through the machines, inserters and belts that are joined, use the row below the picture.

2. Change its settings in the panel at the left.

   If you select more than one inserter, a change goes to each of them.

3. To move or copy the selection, click **Move** or **Copy**, then click its new place. To take it away, click **Remove**.

4. If a change is wrong, click **Undo**. **Redo** makes the change again.

### Values that the site finds

A value has the word **Automatic** or the badge AUTO when the site finds it from your build. It changes with the build. A value
that you gave has the word **Set** and stays. **Use automatic filters**, and other commands like it, give the value back to the site.

The fields below **Used for the clock** are different. They change what the clock uses and not what is in the layout. Such a value is an override.
It has the mark **Override**, and **Reset** or **Reset to 16** takes it back. For an inserter these are:

- **Hand size**: the most items that the inserter holds.
- **Enabled**: when the inserter is on. **Automatic** lets the generator choose. **Always on** gives it no enable windows. With
  **Clocked** you give the enable windows.

### Facts that the site cannot see

The positions do not show all facts. An example is where a belt goes after the last machine. The panel then shows a question. Answer it there. The answer
stays with the entity when you change or save the build.

## Make a clock

1. Read the panel at the left. If something stops the clock, it is in the list of problems. Click a line to go to its entity.

   **Generate** is off while there is a problem that stops a clock, or a question that you must answer first. Some questions have
   a default. They do not stop **Generate**.

2. If your build has more than one section, choose the one to clock in **Section to clock**.

3. Click **Generate**.

   You can change the build while the site makes clocks. The clocks are then for the build before the change, and the site shows this.

## Look at the build

| To do this | Use |
|---|---|
| Choose what the picture shows, such as modules, belt numbers or filters | **Layers** |
| See the most that each machine can make, or what it must make for the setpoint | **Max** and **At target** |
| Show all of the build | **Whole build** |
| Show the selection from near | **Focus selection**, or double-click the entity |
| Show each new selection from near | **Follow selection** |
| Compare all machines, inserters or belts in a table | **List** |
| See which entity gives items to which | **Diagram**. It shows settings only: change them in **List** or **Layout**. |

## Keyboard shortcuts

Press **?** in the picture to see this list on the site. A shortcut does not work while a text field or a dialog has the focus. On a Mac, use **Cmd** for **Ctrl**.

| Keys | Function |
|---|---|
| **Tab** | Go into the picture and out of it |
| **Arrow keys** | Go to the next entity. With an entity in your hand, go to the next square. |
| **Shift + Arrow keys** | Add the next entity to the selection. With an entity in your hand, go 5 squares. |
| **Page Down** and **Page Up** | Go through all entities, row by row |
| **Enter** or **Space** | Select the entity, put down what is in your hand, or start and complete a belt |
| **Ctrl+A** | Select all entities |
| **E** | Go to the settings of the selected entity |
| **Q** | Take one more of the entity below the pointer in your hand, with its settings, or put away what is in your hand |
| **R** and **Shift + R** | Turn clockwise and counterclockwise |
| **M** | Move the selection |
| **C** | Copy the selection |
| **Delete** or **Backspace** | Remove the selection |
| **Escape** | Stop a belt, put away what is in your hand, or clear the selection |
| **Ctrl+Z** | Undo |
| **Ctrl+Shift+Z** or **Ctrl+Y** | Redo |
| **F** | Show the selection from near, or all of the build |
| **+** and **-** | Zoom in and out |
| **Home** or **0** | Show all of the build |

## Result

The build is in **Your builds**, in this browser. To keep it in a file, use **Save build file** in the ⋮ menu. **Open build file…** opens it again.

A build of the form still opens in the form. **New build** in **Your builds** opens the Layout view. On an empty build of the form, **Build by hand** on the introduction card keeps the form open.

## Related information

- [Edit a pasted blueprint in the Layout view](edit-in-the-layout-view.md)
- [Parts of a clock blueprint](clock-blueprint-parts.md)
