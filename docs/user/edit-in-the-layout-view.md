---
$schema: urn:oasis:names:tc:dita:xsd:task.xsd
id: edit-in-the-layout-view
---

# Edit a pasted blueprint in the Layout view

Open a blueprint of your build in the Layout view. There you see each entity at its position. You can move entities, add
more, and change their settings. The site reads the build again after each change.

## Before you start

- You have a blueprint of your build in the clipboard. See [Paste a blueprint of your build](paste-a-blueprint.md).
- The blueprint has the full build that you want to edit. The Layout view opens a full blueprint, not some of it.
- The blueprint has one product, which is an item that the build makes and does not use. The Layout view cannot open a
  blueprint with more than one product yet. The dialog then tells you this. Use **Import Selected** for such a blueprint. It opens in the form.

## Procedure

1. On the clock generator site, click **Paste from Factorio**.

   The **Confirm Import from Factorio** dialog opens.

2. In **Research profile**, choose the research of your game.

3. If the dialog shows **Section to clock**, choose the whole paste.

   You can choose a section later in the Layout view. If you choose a section or a split here, **Edit in the Layout view** stays off.

4. Answer each question that the dialog shows.

   The questions come before the Layout view. **Edit in the Layout view** stays off while a question has no answer.
   You can change your answers later in the Layout view.

5. Click **Edit in the Layout view**.

   The build opens in the Layout view. If the build that was open is empty, the new one takes its place. **Undo** then
   brings the old one back. If it is not empty, the new one opens beside it. The old one stays in **Your builds**. An example or
   a file that you opened is not empty.

6. Set the item, **Items per Second** and **Copies** above the list of entities.

7. If the blueprint has more than one section, choose one in **Section to clock**.

   The picture shows the entities that are left out in pale colors. Make sure that the item is the one that the
   section makes.

8. Read the problems and the questions in the panel at the left of the picture. Click a line to go to its entity.

9. Click **Generate**.

## Result

The site shows the clocks of the build in **Results**. The build stays in **Your builds** with its positions and settings.

To use the form for the blueprint, click **Import Selected** in the dialog and not **Edit in the Layout view**. The form has no
positions that you can edit. A build of the form does not become a build of the Layout view. To edit it there, paste its blueprint again.

## Related information

- [Build and edit in the Layout view](build-in-the-layout-view.md)
- [Paste a blueprint of your build](paste-a-blueprint.md)
