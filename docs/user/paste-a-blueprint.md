---
$schema: urn:oasis:names:tc:dita:xsd:task.xsd
id: paste-a-blueprint
---

# Paste a blueprint of your build

Copy a blueprint of your build in Factorio, and paste it on the clock generator site. The site reads the build from the
blueprint.

## Before you start

- You have a blueprint from Factorio 2.0 or later. The site does not read an older blueprint.
- The build is assembled in the game. Each machine that needs a recipe has one, or a circuit sets it.
- You know the research of your game. The site uses it for the values of the machines, inserters and belts.

## Procedure

1. In Factorio, make a blueprint of your build. Use one complete copy, or all the copies with their beacons.

   If you copy a blueprint book, the site gives no build. Open the book and copy one blueprint of it.

2. Open the blueprint and click **Export to string**.

   The game shows the blueprint as text.

3. Press **Ctrl+C**.

4. On the clock generator site, click **Paste from Factorio**.

   The build opens in the Layout view. There you see each entity at its position.

   If your browser does not let the site read the clipboard, the **Paste from Factorio** dialog opens. Paste the text
   into **Paste the blueprint here**. If you type or change the text, click **Continue**.

   If the site cannot use the text, the dialog opens and tells you why. The build that was open does not change.

5. Read the message. It tells you what the site read, and which research profile it used.

   If the build that was open is empty and you gave it no name, the new build takes its place. **Undo** in the message
   then brings the old one back. If it is not empty or has a name, the blueprint opens as a new build. The old one stays
   in **Your builds**.

   If you change the open build while the site reads the blueprint, the site keeps your change and does not open the
   blueprint. Text that you type and a window that you open to change the build count as a change. Paste the blueprint
   again.

   If the browser has no more room to save a build, the blueprint does not open, and the message tells you why.

6. In **Research**, choose the research of your game.

   The site starts with the profile that you chose last. The values of the build follow the profile. To make a profile or
   change its numbers, use **Research profiles…** in the ⋮ menu.

7. If the site shows **Section to clock**, choose the section to make a clock for.

   The picture shows the entities that are left out in pale colors.

8. If the site shows **Choose what to clock**, choose the product to make a clock for.

   **Generate** stays off while the build has more than one product and you did not choose one.

9. Read the problems and the questions in the panel at the left of the picture. Click a line to go to its entity.

   A question is about a fact that the blueprint does not show: what a mining drill mines, what a lane of a belt holds,
   or if all the copies use one belt. If a lane is empty, choose **Nothing**. Some questions have a default. They do not
   stop **Generate**.

   A note tells what the site did not read, or what the blueprint cannot show. The mark **please check** shows a value
   that the site did not check in the game.

10. Above the list of entities, set the item, **Items per Second** and **Copies** if they are not right.

    The site estimates the maximum output of the machines and rounds it down. The output belt and other limits of the
    build can lower the estimate. At the maximum rate, the clock has no time for recovery. To give the clock time for
    recovery, decrease the rate.

11. Click **Generate**.

## Result

The site shows the clocks of the build in **Results**. The build stays in **Your builds** with its positions, its settings
and its research profile. The site removes circuit wires and combinators from it.

You can move entities, add more, and change their settings. The site reads the build again after each change. See
[Build and edit in the Layout view](build-in-the-layout-view.md).

## Related information

- [Build and edit in the Layout view](build-in-the-layout-view.md)
- [Parts of a clock blueprint](clock-blueprint-parts.md)
