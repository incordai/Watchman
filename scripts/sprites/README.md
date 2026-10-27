# Sprite generators

Dev tools that draw Kai, the pixel character in the break games. Nothing in
the app runs them; the app ships the files they write.

- `make_lumi2.py` draws the shared parts: the canvas, the Watchwheel, the eyes
  and every pose.
- `make_kai.py` draws Kai himself on top of them.

## Regenerate

Needs Python 3 and Pillow (`pip install Pillow`). From this folder:

```
python make_kai.py <out-dir>
```

It writes `spritesheet.png`, `spritesheet.webp` and `pet.json` to `<out-dir>`.
Kai no longer ships with the app; Ravi does (below).

The sheet is an 8 x 9 atlas of 192 x 208 frames, one animation per row. If a
row's frame count changes, update `KAI_ANIMATIONS` in
`src/features/terminal/arcade/spritePet.ts` to match.

## Packing freehand art

`pack_pet.py` turns a sheet drawn off the grid into that atlas: it finds each
figure by its transparent outline, scales them so the heads match, and lays
the poses its `LAYOUT` names into the rows, feet on Kai's floor line. It reads
the 6-row template Ravi is drawn in (6 standing, run, run, gestures, sitting,
standing poses; 6/7/7/7/7/7 figures) and stops if a sheet does not match.

```
python pack_pet.py ravi/source.webp ../../public/sprites/ravi/spritesheet.webp
```

`ravi/source.webp` is Ravi's art as drawn; the app ships the packed sheet.
`pets.test.ts` fails if a shipped sheet is not the atlas size.
