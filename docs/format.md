# The baked map

Per region, `r.<x>.<z>/` holds:

| File | Contents |
|---|---|
| `index.json` | The format, the tile list with quad counts, and where each tile is in `tiles.bin` |
| `atlas.png` | Texture atlas |
| `tiles.bin` | Every tile of the region |
| `solid.bin` | What a walker bumps into, per tile (about 4% of `tiles.bin`) |
| `anim.bin` | The animated textures' frames, and where flames and smoke are |

`tiles.bin` starts with all the coarse tiles in one pack. Then, per tile,
come the quads only level 0 has, the quads levels 0 and 1 share, and the
quads only level 1 has. Either level is one run of bytes, which the viewer
reads with an HTTP Range request. Getting closer downloads only the level 0
remainder, since the shared part is already there. Each part is gzipped on
its own. The format is documented where it is written (`tile_payload` and
`write_tiles` in `src/tiles/tiles.c`) and decoded in `viewer/js/tile.js`.

The daylight inside rooms (`src/light/room.c`) is kept by voxel of air, not
by corner: a small grid of levels in each tile's shared part, from which the
viewer works out what each corner has. Corners the grid would get wrong are
written out, so the viewer never shows other than what was baked.

`solid.bin` holds, per block, the height each quarter of its floor is
solid to, plus flags for water, lava and climbing, as a small palette and a
byte per block per tile. The viewer reads only the tiles around the walker.
It is optional: a region without it (`"solid"` missing from `index.json`)
can still be viewed, just not walked. Written in `src/tiles/solid.c`, read
in `viewer/js/walk.js`.

`anim.bin` holds the frames of the animated block textures (`atlas.png`
has the first), the flame and smoke sprites, and a point per torch, candle,
fire and campfire. Optional too: without it (`"anim"` missing from
`index.json`) nothing moves. Written in `src/tiles/anim.c`, read in
`viewer/js/anim.js`.

`map.json` and every `index.json` carry the format number (`"format"`).
The baker writes 4, the viewer reads 2 to 4 (3 has no daylight inside
rooms, 2 besides is packed 7-13% larger); a map in any other format it
refuses and asks for a rebake.
`prism map` bakes every region of an older map again, once.

A world taller than the usual -64..319 (a datapack's dimension height) is
baked as tall as its blocks go. Vertex positions are int16 in 1/64 block,
which reaches 511 either way, so a region whose blocks reach past y ±504
has its vertices stored from a y origin of its own, `"oy"` in its
`index.json` (missing means 0). Each region's `index.json` also lists its
tiles' lowest and highest column tops (`"ty"`, in the order of `"tiles"`)
and the region's (`"y"`, copied into its `map.json` entry), which the
viewer's distances to them go by. Maps without them are taken to be of the
usual height.

`map.json` also gives the world's water surface (`"sea"`, the height of
the top water block that most of its water columns have). The ground mist
lies on it and the view starts just above it, so a map whose sea is not at
the game's usual height (y 62) is not buried in mist. A map without it
(baked before) is taken to be at 62.

Caves are left out, as BlueMap does: unlit spaces below y 55, 7 under the
usual sea. Where a region's water is lower, the cut follows it down (never
up), so the closed rooms of a town built on an old superflat world at y 5
are kept. The sky's light gets past slabs and stairs, so a roof of them
is never taken for a cave's ceiling.
