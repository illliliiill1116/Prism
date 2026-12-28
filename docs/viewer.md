# The viewer

## Putting a map online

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
site, see [embedding.md](embedding.md).

## Controls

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

## Speed

A browser with WebGL 2 and, for the whole picture, a graphics card of its
own. Milliseconds a frame at 1920×1080, in the world of the README's pictures
(16.7 is 60 frames a second, 33 is 30):

| | GeForce RTX 5070 | Radeon graphics built into a Ryzen 7 9800X3D |
|---|---|---|
| Everything | 7-8 | 130-230 |
| What the viewer settles on by itself | 7-8 | 30-40 |

That Radeon is about the least there is today; most laptops have more. On the
RTX 5070 everything takes 10 ms at 2560×1440 and 18 ms at 3840×2160.

The viewer times a few frames before the map shows, and watches how fast they
come from then on. Where that is too slow it takes off, in this order and only
as far as needed:

1. resolution, on screens with more than one pixel a point
2. the live shadows and the sheen by lamplight (the baked light and its
   shadows stay)
3. detail far away
4. a quarter of the resolution each way

All of it comes back when there is room for it, and a photo is always at full
resolution. The [parameters](#url-parameters) `shadow=1` and `pr=` keep the
live shadows and the resolution whatever they take; `fx=0`, or the **F** key,
saves more still. Everything on uses about 1.4 GB of graphics memory, and
`fx=0&shadow=0` 0.4 GB.

## URL parameters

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
| `shadow=0`, `shadow=1` | No live shadow maps, only the baked shadows; or live ones however [slow](#speed) |
| `lampshadow=0` | No live shadows or sheen by lamplight; saves about 200 MB of graphics memory |
| `sheen=` | How much of the lamps' light the faces around them give back towards the eye (1, 0 = none) |
| `awb=` | How far the white balance follows the lamps' colour in a room lit by them (0.38, 0 = not at all) |
| `sunspeed=` | How fast the day goes by with **T**, in degrees a second (1: a day in 6 minutes) |
| `pr=`, `budget=` | Fixed pixel ratio; most quads drawn, in millions (8; 2 on a phone or with 4 GB or less) |
| `diag`, `diag&bench` | Diagnostics on screen; with `bench`, frame timings once the tiles are in |
| `glb=<file>` | A single region's `region.glb` (from `prism bake ... glb`) instead of a map |
