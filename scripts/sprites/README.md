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
Copy `spritesheet.webp` and `pet.json` over the ones in `public/sprites/kai/`.

The sheet is an 8 x 9 atlas of 192 x 208 frames, one animation per row. If a
row's frame count changes, update `KAI_ANIMATIONS` in
`src/features/terminal/arcade/spritePet.ts` to match.
