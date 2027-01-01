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

   The **Confirm Import from Factorio** dialog opens.

   If your browser does not let the site read the clipboard, the **Paste from Factorio** dialog opens. Paste the text
   into **Paste the blueprint here**. If you type or change the text, click **Continue**.

5. In **Research profile**, choose the research of your game.

   The values of the build follow the profile. To make a profile or change its numbers, use **Research profiles…** in
   the ⋮ menu.

6. If the dialog shows **Section to clock**, choose the section or the product to make a clock for.

7. Answer each question that the dialog shows. Click **Next** to go to the next question.

   A question is about a fact that the blueprint does not show: what a mining drill mines, what a lane of a belt holds,
   or if all the copies use one belt. **Import Selected** stays off while a question has no answer.
   If a lane is empty, choose **Nothing**.

8. If the dialog does not show the settings, click **Import settings**.

   The settings show at once if there is no section or product to choose and no question.

9. If the settings show **Plan as**, choose to plan the whole build, or some of its groups with their copies.

10. Read the **Setpoint** row. Set the item, the rate and the number of copies if they are not right.

    The site estimates the maximum output of the machines and rounds it down. The output belt and other limits of the
    build can lower the estimate. If your build has a setpoint already, the import replaces it. To keep it, untick
    **Setpoint** if you can. At the maximum rate, the clock has no time for recovery. To give the clock time for
    recovery, decrease the rate.

11. Open the notes under the parts and read them.

    A note tells what the site did not read, or what the blueprint cannot show. The mark **please check** shows a value
    that the site did not check in the game.

12. Make sure that each part you want is selected. Then click **Import Selected**. Over a build of the form, the
    import replaces the build on the site. To keep a part of it, untick that part. Over a build of the Layout
    view, the import opens as a new build beside it.

    To edit the entities at their positions, click **Edit in the Layout view** and not **Import Selected**. This
    button takes the full blueprint. Thus, select all the parts, with **Setpoint**, and plan the whole build. See
    [Edit a pasted blueprint in the Layout view](edit-in-the-layout-view.md).

## Result

The build is on the site: its machines, mining drills, inserters, belts and chests. The site keeps the research
profile with the build.

## Related information

- [Edit a pasted blueprint in the Layout view](edit-in-the-layout-view.md)
- [Parts of a clock blueprint](clock-blueprint-parts.md)
