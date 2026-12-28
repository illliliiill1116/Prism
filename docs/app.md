# The app

Pick a world, drag a box over the part you want, and look at it in the
browser. It comes as a program (below) and as a
[web page](#in-the-browser) with nothing to install.

## On your computer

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
host (GitHub Pages too) and open it in Chrome or Edge, or use
[this one](https://illliliiill1116.github.io/Prism/app/). Drop a world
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
- **Export** gets a map out of the browser, as a website in a zip like the
  app's, and **Delete** frees the space it takes there.
