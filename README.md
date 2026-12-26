# prism

A 3D map of a Minecraft Java Edition world for the browser, with the light
baked in: sun shadows for any time of day, sky light, block light from
torches and lanterns, and sunlight bounced off nearby faces. It reads the
blocks and textures from the client jar, bakes on the CPU only, and writes a
static site.

![A house on a hillside by a pond at night, baked on its own as a diorama](docs/demo.webp)

The demo, viewed in real time in Chrome.

- **[Demo](https://illliliiill1116.github.io/Prism/demo/)**: a piece of a
  world, baked on its own, in the viewer.
- **[Bake your own world](https://illliliiill1116.github.io/Prism/app/)**:
  the app in the browser, nothing to install (Chrome or Edge).

prism is experimental and rough in places: see
[Limitations](#limitations).

## Getting started

There are three ways to use it, all with the same baker:

| | How | Where the maps go |
|---|---|---|
| [In the browser](#in-the-browser) | Open the [app](https://illliliiill1116.github.io/Prism/app/) and drop a world folder on it | The browser's own storage |
| [The app](#the-app) | [Build](#building) `prism` and run it with no arguments (`prism.exe` on Windows) | A folder on this computer |
| [The command line](#baking-a-world) | `prism map <client.jar> <world> <out dir>` | Wherever you say |

Each way gives a map that is a static website: put it on any web host
to share it ([Viewing](#viewing)), or use the app's **Export** to get it
as a zip.

## The app

Run `prism` with no arguments (on Windows, double-click `prism.exe`). It
opens a page in the browser that lists the worlds in Minecraft's saves
folder and the maps baked so far.

1. Pick a world, and which installed game version's textures to use.
2. **Choose an area…** shows the world from above in 2.5D; drag a box over
   the area, and set how deep the ground is cut with the slider.
3. It bakes just that (`prism map --clip`) as a map of its own, in seconds
   for a building or a village. Regions around the spawn, or the whole
   world, can be baked too.

For each map:

- **Open** shows it in the viewer, in a new tab.
- **Update** bakes again only what changed in the world since.
- **Export** downloads it as a website in a zip (the viewer, a page and
  the map). The page opens where the map was last left in the viewer, so
  frame the build there first.
- **Folder** shows its files in the file manager.
- **Delete** removes the map (not the world).

The app is a small web server on `127.0.0.1` (port 8820 or the next free
one) that stops when its window is closed. The maps go to
`%LOCALAPPDATA%\Prism\maps` on Windows and `~/.local/share/prism/maps`
elsewhere. The viewer loads three.js from jsDelivr, so the page needs the
internet.

```bash
build/prism serve [--port n] [--mc dir] [--data dir] [--no-open]
```

`--mc` is Minecraft's folder (by default `%APPDATA%\.minecraft` or
`~/.minecraft`), `--data` where the maps go, and `--no-open` leaves the
browser alone.

## In the browser

The same app runs with nothing to install: put `build-web/` on any static
host (GitHub Pages too) and open it in Chrome or Edge, or use the
[one above](https://illliliiill1116.github.io/Prism/app/). Drop a world
folder on the page (or the whole `saves` folder), or choose one with the
button. It bakes in the page with prism built for the browser, and keeps
the maps in the browser's own storage; nothing is uploaded.

- The textures come from Mojang's servers: the client jar of the world's
  version, about 40 MB, downloaded once.
- Chrome won't let a page pick a folder in `AppData`, so the page can't be
  given `.minecraft` itself, and the world has to be dropped again to
  update its map.
- The first visit reloads once (a service worker sets up the headers
  prism's threads need).
- A bake takes about 1.1 to 1.4 times as long as the native one.
- **Export** gets a map out of the browser, as a website in a zip like the
  app's, and **Delete** frees the space it takes there.

## Baking a world

```bash
build/prism map ~/.minecraft/versions/26.2/26.2.jar \
    ~/.minecraft/saves/MyWorld out/mymap
```

This bakes each region file into `out/mymap/r.<x>.<z>/` and lists them in
`out/mymap/map.json`. The second argument is the world's folder or the
folder of its overworld's region files.

| Option | |
|---|---|
| `--threads n` | Thread count (default: all cores) |
| `--near x,z,r` | Only the regions within `r` regions of the one block `x, z` is in |
| `--clip x0,z0,x1,z1,ymin` | Only the box between blocks `x0, z0` and `x1, z1`, from `ymin` up, as if nothing else were there: a diorama with its sides cut open and lit. Changing the box does not count as a change: bake it into a new folder |

A region file or chunk that cannot be read (a damaged save) is left empty,
with a warning.

Run it again after the world has changed and it bakes only the regions
that changed (and neighbours whose edge did); after rebuilding `prism`, it
bakes everything. A region is swapped in only once its bake is done, so a
map being served is never half updated, and an open viewer reloads it.

When an update changes the output's format, the viewer says so and the map
has to be baked again.

Player heads show their skins when the skins are on disk.
`scripts/fetch_skins.sh <region dir> out/skins` downloads them from
`textures.minecraft.net`. The bake itself never goes online; a head whose
skin is missing keeps its block's own texture.

## Viewing

Copy the viewer next to the map and serve the folder over HTTP:

```bash
cp -r viewer/* out/
cd out && python3 -m http.server 8000
```

Then open `http://localhost:8000/index.html?map=mymap`. The viewer loads
three.js 0.160 from the jsDelivr CDN, so the browser needs internet access.

The viewer fetches only the parts of each region's `tiles.bin` it needs,
with HTTP Range requests. Static hosts and web servers such as nginx,
Apache, GitHub Pages and S3 support these. Python's `http.server` does not:
the viewer then downloads each region's whole file once, which is fine
locally but wasteful over the internet.

To put the viewer in a page of your own, or serve the map from another
site, see [docs/embedding.md](docs/embedding.md).

### Controls

- Drag to orbit, right-drag to pan, and use the wheel (or the bar on the
  right) to zoom.
- WASD (or the on-screen pad) moves, Q/E go down/up, and Shift goes faster.
  When you stop, the orbit turns about what is in the middle of the screen.
- **V** or the person button switches to fly mode; the picture stays as
  it was in orbit. Click to capture the mouse (Esc releases it). W flies
  where the view points, Space/E and Shift/Q go up/down, and the wheel sets
  the speed.
- In fly mode, **G** walks, as in Minecraft: Space jumps, swims and
  climbs, and W twice or Shift runs. **G** again flies.
- The time-of-day bar at the top left sets the sun (06:00 sunrise, 18:00
  sunset, the moon by night); **[** and **]** step it, and **T** or ▶ lets
  the day go by.
- **F** toggles the effects (grading, bloom, tilt-shift, light shafts),
  which are on to begin with.
- **M** or MIST switches the ground mist (the haze lying on the map's
  water level) off and on; the browser remembers it.
- **C** or CAM opens the camera panel: focal length, exposure, white
  balance and aperture.
- **P** saves a photo, up to 4× the screen size, 16 samples a pixel and without
  the tilt blur the screen shows from above. **H** hides the controls.
  **?** or the ? button lists all of this.
- The corner button puts the viewer full screen (where a browser cannot,
  as on an iPhone, it fills the window); Esc leaves.

### URL parameters

The view is kept in the address, so a reload or a shared link opens the same
place. Embedded, the same names are `createViewer`'s options.

| Parameter | Meaning |
|---|---|
| `map=<dir>` | The baked map to load |
| `cam=x,y,z`, `at=x,y,z` | Camera position and target, in world coordinates |
| `sun=<deg>` | Sun angle: 0 sunrise (east), 180 sunset, 180–360 night |
| `fly=1`, `walk=1`, `fov=<deg>` | Fly mode, walking (with `fly=1`), field of view |
| `fx=0` | Start with the effects off |
| `ev=`, `wb=`, `fstop=`, `mini=1` | Exposure (raised, it lifts the dark and spares what is well lit), white balance, aperture, miniature blur |
| `wave=`, `ripple=` | Wind on plants and water ripple strength (0 = still) |
| `anim=0` | No animation: textures and firelight stand still, no flames or smoke, no live lamp shadows |
| `lamps=` | How bright lamps are in the water's mirror at night (1, 0 = no brighter than the rest) |
| `rays=`, `mist=`, `stars=`, `bloom=`, `sat=` | Light shafts, ground mist, stars, bloom and saturation strength |
| `ao=` | Contact shade strength: the soft dark where things meet (0 = off, 1.1 = as it is) |
| `glow=` | How bright light-giving blocks are (5) |
| `shadow=0` | No live shadow maps, only the baked shadows |
| `lampshadow=0` | No live shadows or sheen by lamplight; saves about 160 MB of graphics memory |
| `sheen=` | How much of the lamps' light the faces around them give back towards the eye (1, 0 = none) |
| `awb=` | How far the white balance follows the lamps' colour in a room lit by them (0.38, 0 = not at all) |
| `sunspeed=` | How fast the day goes by with **T**, in degrees a second (1: a day in 6 minutes) |
| `pr=`, `budget=` | Fixed pixel ratio; most quads drawn, in millions (8; 2 on a phone or with 4 GB or less) |
| `diag`, `diag&bench` | Diagnostics on screen; with `bench`, frame timings once the tiles are in |
| `glb=<file>` | A single region's `region.glb` (from `prism bake ... glb`) instead of a map |

## A picture instead (2.5D)

![A savanna village by a jungle at sunset, in 2.5D](docs/iso-village.webp)

A savanna village at sunset (`--scale 8 --ss 2 --ymin 48 --sun 160`), and
inset, one of its houses in the morning (`--scale 32 --ss 2 --sun 50`).

```bash
build/prism iso ~/.minecraft/versions/26.2/26.2.jar \
    ~/.minecraft/saves/MyWorld -300 -300 300 300 area.png --scale 4
```

draws the world from x, z = -300, -300 to 300, 300 (both corners inside)
as an isometric PNG on the CPU, with the same mesh and baked light as the
viewer at one time of day.

| Option | |
|---|---|
| `--sun deg` | The sun along its arc: 0 sunrise, 90 noon, 180 sunset, past that the moon (default 136.4) |
| `--scale px` | Pixels a block, 1-64 (default 16); below 16 the textures are filtered down |
| `--ss n` | n x n samples a pixel, 1-4 (default 1): smoother edges |
| `--ymin y` | The lowest level drawn (default -64, the world's bottom) |
| `--yaw deg` | Turn the area about its middle first (0 is the usual view; any angle) |
| `--bounce-rays n` | Rays the bounced sun is gathered over at each corner, 1-48 (default 16; the bake's 48 is a little smoother and slower) |
| `--threads n` | Default 16 |
| `--noshadow` | Baked shadows only, no shadow map |

How it is drawn, its memory use, how to put neighbouring pictures
together, and `prism overview` (whole regions drawn quickly, for the app's
area picker): [docs/iso.md](docs/iso.md).

## Building

Requires Linux, GCC (C11), GNU make and zlib (`sudo apt install
build-essential zlib1g-dev` on Debian / Ubuntu).

```bash
make
```

This builds `build/prism`, `build/skinlist` and the libraries under
`libs/` they use. The default flags include `-march=native`.

| Target | Builds | Needs |
|---|---|---|
| `make win` | `build-win/prism.exe` for Windows 10 and later: one file, everything linked in, for any x86-64 CPU from about 2009 on (`-march=x86-64-v2`) | MinGW-w64 (`sudo apt install gcc-mingw-w64-x86-64 libz-mingw-w64-dev`) |
| `make web` | The app as a static site in `build-web/`, with prism built from the same sources for the browser ([In the browser](#in-the-browser)) | Emscripten (emsdk on the `PATH`) |
| `make wasm` | The same for Node, run as the command is | Emscripten |

Windows 11's Smart App Control refuses to run `prism.exe` unless it is
signed.

How the source is laid out, checking the browser build against the native
one, and how the demo and the GitHub Pages site are made:
[docs/developing.md](docs/developing.md).

## How it works

`prism` loads one region plus a 32-block margin, so faces at the edges cull
and shadows fall in from the neighbours. It meshes the blocks with their
models from the jar and bakes light at every quad corner:

- **Sun:** where along its arc the sun is visible.
- **Sky:** how much of the sky the corner sees.
- **Rooms:** the daylight that comes in at doors and windows, spread through
  the air inside, so rooms are not black by day.
- **Block light:** rays to the light sources, so torches cast shadows. A faint
  tail reaches further than the game's light (up to 30 blocks).
- **Bounce:** sunlight reflected off the lit faces around the corner.

The viewer then lights each corner for wherever the sun is. Within about 130
blocks of the eye live shadow maps take over the sun's shadows, sharp close to
what casts them and softer farther from it; beyond, the baked ones remain.
The nearest 60 flames and lanterns cast live shadows too, up to 40 blocks from
the eye, and show as a soft sheen on the faces around them. In a room lit by
lamps the white balance goes some of the way to their colour, as eyes do.

Each region is cut into 64-block tiles at three levels of detail:

| Level | Contents | Shown |
|---|---|---|
| 0 | Everything | Up to 192 blocks away |
| 1 | No small plants, opaque leaves | Up to 640 blocks away |
| 2 | 4×1×4-block cells of mean colour | Beyond that |

What a bake writes, and how it finds the water level and leaves out caves:
[docs/format.md](docs/format.md).

A region of natural terrain bakes to about 7 MB, an empty one to almost
nothing. The viewer downloads only what it shows.

## Limitations

- Built on Linux (also for Windows, see [Building](#building)); macOS
  untested. Mostly tried in Chrome. Overworld only.
- Water is naive: a flat surface with made-up ripples, which mirrors only
  what is on the screen (and the sky where that runs out).
- The haze and the ground mist are tuned by eye on a few maps; close to
  the water they can be too thick (**M** turns the mist off).
- Far off, the map turns into coarse cells of mean colour, so distant
  views are blocky.
- Entities (mobs, item frames, paintings, armour stands, boats, minecarts)
  are not drawn, nor is the text on signs.
- Barriers, light blocks and structure voids are not drawn; they are
  invisible in the game too.
- Some blocks are drawn still: a block mid-move in a piston settled where
  it was going, an active conduit as its shell, end portals with a still
  starfield, and dragon and piglin heads at rest.
- Chunks compressed with LZ4 (`region-file-compression=lz4`) or too large
  for the region file (`.mcc` files) are not read; the bake warns and
  leaves them empty.
- Baking needs up to about 2 GB of memory (one region at a time, in
  full); a world taller than the usual -64..319 takes more. A region is
  drawn at most 1008 blocks high.
- `prism map` does not notice a neighbour's edge chunk being deleted
  (only saved), so after trimming a world, bake it into a new folder.

## License

The code is under the MIT License (`LICENSE`). The IHOU pictures in
`docs/` are not: they show a map made by others, under its own terms.

<p>
  <img src="docs/ihou-lanterns.webp" alt="Lanterns and lit windows" width="49%">
  <img src="docs/ihou-airships.webp" alt="Airships" width="49%">
</p>

![IHOU at night, the whole build](docs/ihou-overview.webp)

The map is "IHOU" (違法建築), built by 168 players at the Minecraft違法建築イベント
of マインクラフト建築コミュニティ (@mc_kenchiku_com) in January 2020.
It is not part of this project and was not made by us: the world, its terms and its
download are at
<http://blog.livedoor.jp/mc_kenchiku_com/archives/1076765264.html>.
