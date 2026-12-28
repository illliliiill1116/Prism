/* What moves by itself: the animated block textures (fire, lanterns, lava,
 * sea lanterns...), and the flames and smoke of torches, candles, fires and
 * campfires. ?anim=0 keeps all of it still.
 *
 * Both come from a region's anim.bin (see prism's src/tiles/anim.c), read
 * once the region is in; a map baked before it stays still.
 *
 * Textures: a frame is written over its cell of the region's atlas on the
 * GPU, mip levels and all, when the game would change it, and only while a
 * tile with something animated is near and in view.
 *
 * Particles: nothing is simulated. Each point has a fixed number of quads
 * and the vertex shader places every one from the time alone, so a photo's
 * tiles agree and nothing is uploaded per frame. */
import * as THREE from "three";

export function setupAnim(app) {
    const { q, renderer, camera, scene, sunU, waveU, LAYER_FILTER, LAYER_FLAME, flameU, FLAMES } = app;
    const ON = q.get("anim") !== "0";
    const FAR = 96;          /* blocks: past it textures and small flames keep still */
    const FAR_SMOKE = 224;   /* campfire smoke, which is large, is seen from further */
    const TILE = 64, SPRITES = 23, BLEND_STEPS = 8;
    /* the kinds of anim.c's points: flame sprite (-1 none) and size, smoke
       puffs, their life (s), rise (blocks) and size */
    const KINDS = [
        { flame: 0, size: 0.15, puffs: 2, life: 1.6, rise: 0.55, puff: 0.09 },  /* torch */
        { flame: 1, size: 0.15, puffs: 2, life: 1.6, rise: 0.55, puff: 0.09 },  /* soul torch */
        { flame: 2, size: 0.15, puffs: 2, life: 1.6, rise: 0.55, puff: 0.09 },  /* copper torch */
        { flame: 0, size: 0.075, puffs: 1, life: 1.4, rise: 0.35, puff: 0.05 }, /* candle */
        { flame: -1, puffs: 12, life: 5.5, rise: 4.5, puff: 0.32, big: 1 },      /* campfire */
        { flame: -1, puffs: 22, life: 13, rise: 19, puff: 0.5, big: 1 },        /* campfire on hay */
        { flame: -1, puffs: 3, life: 2.2, rise: 1.6, puff: 0.2 },               /* fire */
        /* lanterns: nothing rises, and their light is steady; they cast shadows (lamps.js) */
        { flame: -1, puffs: 0 }, { flame: -1, puffs: 0 },
    ];
    const FLAMES_EACH = 2; /* flames a point, in turn: one is young while the other goes out */

    /* ---- anim.bin ---- */
    async function read(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        const file = await res.arrayBuffer(), head = new DataView(file);
        if (head.getUint32(0, true) !== 0x4D4E4150 || ![1, 2].includes(head.getUint32(4, true))) throw new Error(`${url}: not an anim.bin this viewer reads`);
        const s = new Blob([new Uint8Array(file, 8)]).stream().pipeThrough(new DecompressionStream("deflate"));
        const buf = await new Response(s).arrayBuffer(), dv = new DataView(buf);
        let at = 0;
        const u16 = () => { const v = dv.getUint16(at, true); at += 2; return v; };
        const textures = [];
        for (let n = u16(); n > 0; n--) {
            const t = { x: u16(), y: u16(), w: u16(), h: u16(), frames: u16(), steps: [], total: 0, shown: "0", cells: new Map() };
            const ns = u16();
            t.blend = u16();
            for (let i = 0; i < ns; i++) { const f = u16(), ticks = u16(); t.steps.push([f, ticks]); t.total += ticks; }
            t.data = new Uint8Array(buf, at, t.frames * t.w * t.h * 4);
            at += t.data.length;
            textures.push(t);
        }
        const sprites = new Uint8Array(buf, at, SPRITES * 1024);
        at += sprites.length;
        const tiles = new Uint8Array(buf, at, 64);
        at += 64;
        const n = dv.getUint32(at, true);
        at += 4;
        const points = [];
        for (let i = 0; i < n; i++, at += 8) {
            points.push([dv.getUint16(at, true) / 64, dv.getInt16(at + 4, true) / 16, dv.getUint16(at + 2, true) / 64, dv.getUint16(at + 6, true)]);
        }
        return { textures, sprites, tiles, points };
    }

    /* ---- textures ---- */
    const LIN = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4));
    const srgb = l => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
    /* A frame (blended k / BLEND_STEPS towards another) as the atlas has it
     * (build_atlas): edge pixels half its size around, the mean colour in
     * clear texels, then its mip levels, for as long as the cell halves
     * evenly on the atlas's own. */
    function cell(t, f, g, k) {
        const key = `${f},${g},${k}`;
        const old = t.cells.get(key);
        if (old) return old;
        const { w, h } = t, px = new Uint8Array(w * h * 4), a = f * px.length, b = g * px.length, m = k / BLEND_STEPS;
        const sum = [0, 0, 0];
        let n = 0;
        for (let i = 0; i < px.length; i++) px[i] = Math.round(t.data[a + i] + (t.data[b + i] - t.data[a + i]) * m);
        for (let i = 0; i < px.length; i += 4) if (px[i + 3]) { n++; for (let c = 0; c < 3; c++) sum[c] += px[i + c]; }
        if (n) for (let i = 0; i < px.length; i += 4) if (!px[i + 3]) for (let c = 0; c < 3; c++) px[i + c] = sum[c] / n;
        let W = 2 * w, H = 2 * h, X = t.x - w / 2, Y = t.y - h / 2, d = new Uint8Array(W * H * 4);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const sx = Math.min(Math.max(x - w / 2, 0), w - 1), sy = Math.min(Math.max(y - h / 2, 0), h - 1), s = (sy * w + sx) * 4;
                d.set(px.subarray(s, s + 4), (y * W + x) * 4);
            }
        const levels = [{ X, Y, W, H, d }];
        while (!((W | H | X | Y) & 1)) {
            const W2 = W / 2, H2 = H / 2, e = new Uint8Array(W2 * H2 * 4);
            for (let y = 0; y < H2; y++)
                for (let x = 0; x < W2; x++) {
                    const p = (y * 2 * W + x * 2) * 4, at = [p, p + 4, p + W * 4, p + W * 4 + 4], o = (y * W2 + x) * 4;
                    for (let c = 0; c < 3; c++) e[o + c] = srgb((LIN[d[at[0] + c]] + LIN[d[at[1] + c]] + LIN[d[at[2] + c]] + LIN[d[at[3] + c]]) / 4);
                    e[o + 3] = Math.round((d[at[0] + 3] + d[at[1] + 3] + d[at[2] + 3] + d[at[3] + 3]) / 4);
                }
            W = W2; H = H2; X /= 2; Y /= 2; d = e;
            levels.push({ X, Y, W, H, d });
        }
        t.cells.set(key, levels);
        return levels;
    }
    /* the step tick falls in, and how far into it */
    function frameAt(t, tick) {
        let r = tick % t.total, i = 0;
        while (r >= t.steps[i][1]) r -= t.steps[i++][1];
        const f = t.steps[i][0], g = t.blend ? t.steps[(i + 1) % t.steps.length][0] : f;
        const k = f === g ? 0 : Math.floor(r / t.steps[i][1] * BLEND_STEPS);
        return [f, k ? g : f, k];
    }
    function drawFrames(region, tick) {
        const gt = renderer.properties.get(region.mats[0].map).__webglTexture;
        if (!gt) return; /* the atlas has not come yet */
        const gl = renderer.getContext();
        let bound = false;
        for (const t of region.anim.textures) {
            const [f, g, k] = frameAt(t, tick), key = `${f},${g},${k}`;
            if (key === t.shown) continue;
            t.shown = key;
            if (!bound) {
                renderer.state.activeTexture(gl.TEXTURE0);
                renderer.state.bindTexture(gl.TEXTURE_2D, gt);
                /* as three sets them for each upload of its own */
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
                bound = true;
            }
            cell(t, f, g, k).forEach((l, i) => gl.texSubImage2D(gl.TEXTURE_2D, i, l.X, l.Y, l.W, l.H, gl.RGBA, gl.UNSIGNED_BYTE, l.d));
        }
    }

    /* ---- flames and smoke ---- */
    const partU = {
        uTime: waveU.uTime, uSkyCol: sunU.uSkyCol, uDayK: { value: 1 },
    };
    const VS = far => `
attribute vec4 aPoint;  /* where, and a number of its own */
attribute vec4 aLook;   /* sprite, size, life, rise */
attribute vec3 aMore;   /* which of the point's, of how many; 1 for a campfire's puffs */
uniform float uTime;
varying vec2 vUv;
varying float vAge, vSeed;
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
	float life = aLook.z, t = uTime / life + (aMore.x + hash(aPoint.w)) / aMore.y;
	float seed = aPoint.w * 7.31 + aMore.x * 3.17 + mod(floor(t), 97.0) * 1.73, age = fract(t);
	vec3 p = aPoint.xyz;
	float size = aLook.y, sprite = aLook.x;
	vec2 r = vec2(hash(seed), hash(seed + 1.3)) - 0.5;
#ifdef FLAME
	/* the game's: hangs over the wick and dwindles */
	p += vec3(r.x * 0.05, aLook.w * age - 0.45 * aLook.y, r.y * 0.05);
	size *= (0.75 + 0.25 * hash(seed + 2.1)) * (1.0 - 0.6 * age * age);
#else
	p.xz += r * (aMore.z > 0.5 ? 0.5 : 0.1);
	p.y += aLook.w * age * (0.85 + 0.3 * hash(seed + 2.1));
	/* a light wind, the same for all */
	p.xz += vec2(0.8, 0.45) * age * age * aLook.w * 0.16 + 0.05 * aLook.w * age * sin(uTime * 0.7 + aPoint.w + vec2(0.0, 1.7));
	size *= aMore.z > 0.5 ? 0.75 + 0.6 * age : 1.0 - 0.3 * age;
	/* a campfire's puff keeps its shape, one of the full ones (the last are
	   a few stray texels); any other its three fullest */
	sprite = aMore.z > 0.5 ? 13.0 + floor(hash(seed + 4.7) * 4.99) : 8.0 + floor((1.0 - age) * 2.99);
#endif
	vAge = age;
	vSeed = hash(seed + 6.1);
	vUv = vec2((sprite + clamp(position.x + 0.5, 0.0, 1.0)) / ${SPRITES}.0, 0.5 - position.y);
	vec4 mv = modelViewMatrix * vec4(p, 1.0);
	size *= 1.0 - smoothstep(${(far * 0.8).toFixed(1)}, ${far.toFixed(1)}, -mv.z);
	mv.xy += position.xy * 2.0 * size;
	gl_Position = projectionMatrix * mv;
}`;
    const mkMat = (frag, far, o) => new THREE.ShaderMaterial({ uniforms: { ...partU, tSprite: { value: null } }, vertexShader: VS(far), fragmentShader: frag, ...o });
    const FLAME_FS = `
uniform sampler2D tSprite;
varying vec2 vUv;
varying float vAge, vSeed;
void main() {
	vec4 c = texture2D(tSprite, vUv);
	if (c.a < 0.5) discard;
	/* over 1, to glow as the lamps' own texels do */
	gl_FragColor = vec4(c.rgb * 1.5, 1.0);
	#include <colorspace_fragment>
}`;
    const SMOKE_FS = `
uniform sampler2D tSprite;
uniform vec3 uSkyCol;
uniform float uDayK;
varying vec2 vUv;
varying float vAge, vSeed;
void main() {
	vec4 c = texture2D(tSprite, vUv);
	float a = c.a * (1.0 - smoothstep(0.35, 1.0, vAge));
#ifdef BIG
	a *= 0.55 * smoothstep(0.08, 0.26, vAge); /* from above the flames, which it would hide */
#else
	a *= 0.4 * smoothstep(0.0, 0.1, vAge);
#endif
	if (a < 0.01) discard;
#ifdef BIG
	vec3 col = c.rgb * (0.55 + 0.25 * vSeed);
#else
	vec3 col = c.rgb * 0.12;
#endif
	/* the sky's light, and the fire's from under it, soon out of reach */
	col *= uSkyCol * uSkyCol * uDayK + vec3(1.0, 0.42, 0.13) * 0.5 * exp(-vAge * 6.0);
	gl_FragColor = vec4(col, a);
	#include <colorspace_fragment>
}`;
    const spriteMats = () => [mkMat(FLAME_FS, FAR, { defines: { FLAME: 1 } }),
                              mkMat(SMOKE_FS, FAR, { transparent: true, depthWrite: false }),
                              mkMat(SMOKE_FS, FAR_SMOKE, { defines: { BIG: 1 }, transparent: true, depthWrite: false })];
    app.warmInScene.push(...spriteMats());
    const quad = new THREE.PlaneGeometry(1, 1);
    function particles(points, mat, layer, order, each) {
        const at = [], look = [], more = [];
        for (const [x, y, z, kind] of points) {
            const K = KINDS[kind];
            if (!K) continue;
            const id = (x * 12.9898 + z * 78.233 + y * 37.719) % 61.7;
            each(K, (n, l, big) => {
                for (let i = 0; i < n; i++) { at.push(x, y, z, id); look.push(...l); more.push(i, n, big); }
            });
        }
        if (!at.length) { mat.dispose(); return null; }
        const g = new THREE.InstancedBufferGeometry();
        g.index = quad.index;
        g.setAttribute("position", quad.attributes.position);
        g.setAttribute("aPoint", new THREE.InstancedBufferAttribute(new Float32Array(at), 4));
        g.setAttribute("aLook", new THREE.InstancedBufferAttribute(new Float32Array(look), 4));
        g.setAttribute("aMore", new THREE.InstancedBufferAttribute(new Float32Array(more), 3));
        g.instanceCount = at.length / 4;
        const o = new THREE.Mesh(g, mat);
        o.frustumCulled = false;
        o.layers.set(layer);
        o.renderOrder = order;
        return o;
    }
    /* a tile's points together, to be drawn only while it is near */
    function addParticles(region, { sprites, points }) {
        const tex = new THREE.DataTexture(new Uint8Array(SPRITES * 1024), SPRITES * 16, 16);
        for (let s = 0; s < SPRITES; s++)
            for (let y = 0; y < 16; y++) tex.image.data.set(sprites.subarray(s * 1024 + y * 64, s * 1024 + y * 64 + 64), (y * SPRITES + s) * 64);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        const byTile = new Map();
        for (const p of points) {
            const k = Math.floor(p[2] / TILE) * 8 + Math.floor(p[0] / TILE);
            if (!byTile.has(k)) byTile.set(k, []);
            byTile.get(k).push(p);
        }
        const mats = spriteMats();
        for (const m of mats) m.uniforms.tSprite.value = tex;
        const group = new THREE.Group(), meshes = [];
        group.position.set(region.x0, 0, region.z0);
        for (const [k, ps] of byTile) {
            const ys = ps.map(p => p[1]), box = new THREE.Box3(
                new THREE.Vector3(region.x0 + k % 8 * TILE - 4, Math.min(...ys) - 1, region.z0 + Math.floor(k / 8) * TILE - 4),
                new THREE.Vector3(region.x0 + (k % 8 + 1) * TILE + 4, Math.max(...ys) + 22, region.z0 + (Math.floor(k / 8) + 1) * TILE + 4));
            const add = (o, far) => { if (o) { group.add(o); meshes.push({ o, box, far }); } };
            add(particles(ps, mats[0], LAYER_FLAME, 0, (K, put) => { if (K.flame >= 0) put(FLAMES_EACH, [K.flame, K.size, 1.7, K.size * 0.5], 0); }), FAR);
            /* over the water and the glass, which know only what is behind them */
            add(particles(ps, mats[1], LAYER_FILTER, 2, (K, put) => { if (!K.big) put(K.puffs, [0, K.puff, K.life, K.rise], 0); }), FAR);
            add(particles(ps, mats[2], LAYER_FILTER, 2, (K, put) => { if (K.big) put(K.puffs, [0, K.puff, K.life, K.rise], 1); }), FAR_SMOKE);
        }
        scene.add(group);
        Object.assign(region.anim, { group, meshes, mats, tex });
    }

    /* ---- the light of flames ---- */
    /* how much a flame's light wavers, by kind: a torch less than a fire, a
       candle a little; other lamps not at all, or every lit room would flicker */
    const WAVER = [0.1, 0.1, 0.1, 0.1, 0.2, 0.2, 0.2];
    const LIGHTS_FAR = 72;
    /* -1..1, smooth, never the same: a slow sway with a little quicker one on
       it. Several turns a second were tiring to look at */
    const wave1 = t => { const i = Math.floor(t), f = t - i, h = n => { const s = Math.sin(n * 127.1) * 43758.5453; return 2 * (s - Math.floor(s)) - 1; };
                         return h(i) + (h(i + 1) - h(i)) * f * f * (3 - 2 * f); };
    const waver = (t, seed) => 0.7 * wave1(t * 0.8 + seed * 17.3) + 0.3 * wave1(t * 2.0 + seed * 5.1);
    let lights = [], lamps = [];
    const lightsAt = new THREE.Vector3(Infinity, 0, 0);
    let lightsOf = "";
    /* the nearest flames, looked up again when the eye has moved */
    function nearLights() {
        const key = app.map.regions.filter(r => r.anim).map(r => r.base).join();
        const e = camera.position;
        if (key === lightsOf && lightsAt.distanceTo(e) < 0.5) return;
        lightsOf = key;
        lightsAt.copy(e);
        const near = [];
        for (const r of app.map.regions) {
            if (!r.anim || e.x < r.x0 - LIGHTS_FAR || e.x > r.x0 + 512 + LIGHTS_FAR || e.z < r.z0 - LIGHTS_FAR || e.z > r.z0 + 512 + LIGHTS_FAR) continue;
            for (const [x, y, z, kind] of r.anim.points) {
                const d = Math.hypot(r.x0 + x - e.x, y - e.y, r.z0 + z - e.z);
                if (d < LIGHTS_FAR) near.push({ x: r.x0 + x, y, z: r.z0 + z, kind, d, seed: (x * 12.9898 + z * 78.233 + y * 37.719) % 61.7 });
            }
        }
        near.sort((a, b) => a.d - b.d);
        lights = near.filter(l => l.kind < WAVER.length).slice(0, FLAMES + 1);
        lamps = near.slice(0, app.LAMPS + 1);
    }
    /* faded out towards the first one left out, so none comes or goes at once */
    const edge = (list, n, l) => { const f = list.length > n ? Math.max(list[n].d, 1) : LIGHTS_FAR; return Math.min(1, Math.max(0, (1 - l.d / f) * 4)); };
    function setLights(time) {
        nearLights();
        const e = camera.position, nf = Math.min(lights.length, FLAMES);
        for (let i = 0; i < nf; i++) {
            const l = lights[i];
            flameU.uFlame.value[i].set(l.x - e.x, l.y - e.y, l.z - e.z, WAVER[l.kind] * waver(time, l.seed) * edge(lights, FLAMES, l));
        }
        flameU.uFlames.value = nf;
    }

    /* ---- per region, per frame ---- */
    async function animRegion(region, len) {
        if (!ON || !len) return;
        const mats = region.mats;
        try {
            const a = await read(`${region.base}/anim.bin${region.ver}`);
            if (region.mats !== mats || app.dead) return; /* freed meanwhile */
            region.anim = a;
            addParticles(region, a);
            app.requestDraw();
        } catch (e) { console.warn(e); } /* the map without it is still a map */
    }
    function dropAnim(region) {
        const a = region.anim;
        region.anim = null;
        if (!a) return;
        scene.remove(a.group);
        for (const { o } of a.meshes) o.geometry.dispose();
        for (const m of a.mats) m.dispose();
        a.tex.dispose();
    }
    const frustum = new THREE.Frustum(), vp = new THREE.Matrix4(), box = new THREE.Box3();
    /* Before a draw: shows what is near and turns the textures; whether
     * anything moves in view, so that frames keep coming. */
    function updateAnim() {
        if (!ON || !app.map) return false;
        let moving = false;
        const time = waveU.uTime.value;
        setLights(time);
        /* a wall lit by a flame behind the eye wavers too */
        if (lights.length && lights[0].d < 24) moving = true;
        frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        partU.uDayK.value = 0.35 + 0.65 * Math.min(1, Math.max(0, app.SUN_DIR.y * 4));
        for (const r of app.map.regions) {
            if (!r.anim) continue;
            for (const m of r.anim.meshes) {
                m.o.visible = m.box.distanceToPoint(camera.position) < m.far && frustum.intersectsBox(m.box);
                if (m.o.visible) moving = true;
            }
            let near = false;
            for (const t of r.tiles) {
                if (near) break;
                if (t.shown < 0 || t.d > FAR || !r.anim.tiles[t.tz * 8 + t.tx]) continue;
                box.min.set(t.x - t.half, t.y0 - 64, t.z - t.half);
                box.max.set(t.x + t.half, t.y1, t.z + t.half);
                near = frustum.intersectsBox(box);
            }
            if (near) { drawFrames(r, Math.floor(time * 20)); moving = true; }
        }
        return moving;
    }
    app.drawLamps = () => app.renderLamps(app.map ? lamps : []);
    Object.assign(app, { animRegion, dropAnim, updateAnim });
}
