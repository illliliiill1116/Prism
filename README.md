# prism

prism turns a Minecraft Java Edition world into a 3D map you open in the
browser. Fly over it, walk through it, and move the sun.

![A village at dusk, its lamps lit, between a forest and a lake](docs/village-dusk.webp)

**[See the demo](https://illliliiill1116.github.io/Prism/demo/)** ·
**[Map your own world, in the browser](https://illliliiill1116.github.io/Prism/app/)** ·
[Getting started](#getting-started)

- **Light at any hour.** Shadows from the sun and moon, torches and lanterns
  that light what is around them, daylight that comes in at the windows. It
  is worked out when the map is made, so it is all there wherever you look.
- **It is alive.** Flames flicker, smoke rises, grass and leaves move in the
  wind, and water mirrors what stands over it.
- **You can go in.** Fly, or walk, swim and climb as in the game. A camera
  panel sets the lens and exposure, and one key takes a photo.
- **A whole world or one house.** Bake everything, or drag a box over a
  building and get it as a diorama. After you play on, only what changed is
  baked again.
- **Easy to share.** A map is a static website: put it on any web host and
  send the link.

## Getting started

| | Good for | |
|---|---|---|
| **In the browser** | Trying it out | Open the [app](https://illliliiill1116.github.io/Prism/app/) in Chrome or Edge and drop a world folder on it. Nothing to install, and nothing is uploaded |
| **The app** | One building or a village at a time | [Build](#building) prism and run `build/prism`. It lists your worlds; pick one and drag a box over the part you want |
| **The command line** | Whole worlds, servers | `prism map`, below |

More on the first two: [docs/app.md](docs/app.md).

### From the command line

Make the map from the game's own jar, for the textures, and a world:

```bash
build/prism map ~/.minecraft/versions/26.2/26.2.jar \
    ~/.minecraft/saves/MyWorld out/mymap
```

Put the viewer next to it, serve the folder, and open
`http://localhost:8000/index.html?map=mymap`:

```bash
cp -r viewer/* out/
cd out && python3 -m http.server 8000
```

| Option | |
|---|---|
| `--near x,z,r` | Only the regions within `r` regions of the one block `x, z` is in |
| `--clip x0,z0,x1,z1,ymin` | Only this box, from height `ymin` up, cut open at its sides. For another box, use a new folder |
| `--threads n` | Default: all cores |

Run the same command again after playing and it bakes only the regions that
changed. The map can stay online meanwhile: a region is swapped in once it
is done, and open viewers reload it. If the viewer says a map is of another
format, run it again too.

Player heads show their skins if you fetch those first, with
`scripts/fetch_skins.sh <region dir> out/skins`. The bake itself never goes
online.

## Baking time and size

On a Ryzen 7 9800X3D:

| | Time | Size |
|---|---|---|
| One house, cut out | 2 s | 0.2 MB |
| A region (512×512 blocks) | 16-25 s | 20-35 MB |
| The world in the pictures, 35 regions | 4.5 min | 300 MB |

## Getting around

| | |
|---|---|
| Drag, right-drag, wheel | Turn, pan, zoom |
| **W A S D**, **Q E** | Move; down and up |
| **V** | Fly, looking around with the mouse (Esc lets go of it) |
| **G** | In fly mode: walk, as in the game |
| The bar at the top left, **T** | The time of day; let the day go by |
| **C**, **P** | Camera panel; take a photo |
| **?** | All the keys |

The address always holds the view you are at, so copying it shares the spot.
On slower graphics the viewer leaves out live shadows and detail by itself.
Everything else that can go in the address, and what a web host has to
support: [docs/viewer.md](docs/viewer.md). To put a map in a page of your
own: [docs/embedding.md](docs/embedding.md).

## Still pictures in 2.5D

![A village and the lake house at sunset, in 2.5D, with one of the village's houses enlarged](docs/iso-village.webp)

`prism iso` draws an area as one isometric PNG, with the same light:

```bash
build/prism iso ~/.minecraft/versions/26.2/26.2.jar \
    ~/.minecraft/saves/MyWorld 1190 990 1340 1165 village.png \
    --scale 12 --ss 2 --ymin 50 --sun 160
```

The numbers are two corners, x and z. The house enlarged is from the same
area, drawn at `--scale 32`. A 600×600 area takes 11 seconds and 2.4 GB of
memory at 4 pixels a block. All the options: [docs/iso.md](docs/iso.md).

## Building

On Linux, with GCC, GNU make and zlib (`sudo apt install build-essential
zlib1g-dev` on Debian and Ubuntu):

```bash
make
```

gives `build/prism`, tuned for the processor it was built on.

| | | Needs |
|---|---|---|
| `make win` | `build-win/prism.exe`, one file for Windows 10 and later | MinGW-w64 (`gcc-mingw-w64-x86-64`, `libz-mingw-w64-dev`) |
| `make web` | `build-web/`, the app as a web page | Emscripten |

Windows 11's Smart App Control refuses to run `prism.exe`, as it is not
signed. How the source is laid out:
[docs/developing.md](docs/developing.md); what a map's files hold:
[docs/format.md](docs/format.md).

## Limitations

- Only the Overworld.
- Mobs, item frames, paintings, armour stands, boats and minecarts are not
  drawn, nor is the text on signs. A few blocks stand still: pistons, the
  conduit, end portals.
- Water mirrors only what is on the screen.
- From very far, the land turns into coarse cells of colour.
- Chunks compressed with LZ4, and those too large for the region file
  (`.mcc`), are left empty, with a warning.
- A region is drawn at most 1008 blocks high, and a world taller than usual
  takes more memory to bake.
- `prism map` does not notice chunks deleted at a neighbour's edge. After
  trimming a world, bake it into a new folder.
- Mostly tried in Chrome; not on macOS.

## License

MIT, see `LICENSE`.
