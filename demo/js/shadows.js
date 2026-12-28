/*
 * The live shadow maps: the near sun shadows, and the light shafts' maps.
 *
 * Sun shadows from blockers within a few blocks (steps, fences, grass,
 * flowers) come from a live shadow map, hard edged (smoothed over about a
 * texel); the bake keeps the soft ones from trees and terrain.
 * Thin blocks (fences, posts: _SUN alpha THIN_A) are split the same way
 * further out (THIN_NEAR1), the bake taking their far shadows as whole
 * voxels. Leaves cast as whole blocks, as the
 * bake takes them.
 * Plants cast light shadows and take none from each other. Leaves take
 * none from the map: their shade is baked, light let through their outer
 * layers, and they are lit as foliage (LEAF_SIDE, ?leafside= ?leafback=
 * ?leaftint=); plants likewise (?plantsss=), and sway in the wind
 * (?wave=, 0 = still; frames keep coming while plants are in view).
 * ?shadow=0
 * turns the map off, as slow graphics do (pace.js). The map is laid on the ground (an oblique projection,
 * so its texels stay put as the sun moves), and while the sun moves two
 * maps a SUN_STEP apart are blended rather than one redrawn every frame,
 * which made the hard edges shimmer. While it is still, the second one holds
 * finer maps of what is about the eye, which take all blockers (CAS_R).
 */
import * as THREE from "three";

export function setupShadows(app) {
    const { EYE_GLSL, RAYS, RAY_FAR, SUN_DIR, camera, controls, q, rayU, renderer, scene, sky, sunAt } = app;
    /* ---- near sun shadows ----
     * The bake leaves out blockers that start within NEAR0..NEAR1 blocks along
     * the sun ray; this map puts them back, hard edged, and catches what the
     * voxel bake cannot see at all (grass, flowers, fences). Up close (LIVE1)
     * the maps do without the bake, see casBox. It holds what
     * faces the sun - the distance at which the ray leaves the topmost blocker,
     * as baked - and both sides of cut-out geometry. (Back faces would leave a
     * hole under every block standing on the ground, whose bottom face is
     * culled, and light a band along its foot.) It covers
     * the ground in view, up to 800 blocks across. Plants go in a map of their
     * own: in one map a grass blade on top of a wall hid the wall behind it and
     * punched light holes into the wall's shadow. They cast PLANT_CAST-dark
     * shadows, and take shade only from solid blockers.
     * Edges stay hard: the penumbra is about a texel, widening slightly with
     * the distance to the blocker (PENUMBRA blocks per block), enough to
     * smooth the texel steps. */
    const SHADOW_SIZE = 4096, NEAR0 = 4.0, NEAR1 = 6.0, SHADOW_RANGE = 2000;
    const PENUMBRA = 0.012, PLANT_CAST = 0.5, THIN_NEAR0 = 8.0, THIN_NEAR1 = 12.0;
    const CAS_R = [7, 20, 56, 160], CAS_SIZE = SHADOW_SIZE / 2, LIVE0 = 110, LIVE1 = 150; /* see casBox */
    const PLANT_BIAS = 0.15; /* blocks: see nearShadowIn */
    const shadowOn = q.get("shadow") !== "0";
    app.live = shadowOn; /* off again where frames come too slowly (pace.js) */
    function depthRT(size = SHADOW_SIZE) {
        const n = shadowOn ? size : 1;
        /* the depth is read, and the solid map's colour: the thin flag (see THIN_A) */
        const rt = new THREE.WebGLRenderTarget(n, n, { format: THREE.RedFormat, generateMipmaps: false });
        rt.depthTexture = new THREE.DepthTexture(n, n, THREE.UnsignedIntType);
        return rt;
    }
    /* Maps are drawn at whole SUN_STEPs of the sun's arc while it moves, and
     * the two either side of it blended: a map drawn afresh for every small
     * step resampled every edge and the hard shadows shimmered. Still, the
     * one map is drawn where the sun is. */
    const SUN_STEP = 1;
    /* [solid, plant, water, glass] maps; the water's (where the sun comes into
       it, for CAUSTIC_GLSL) needs no fine detail, nor the glass's: the colour
       the first glass the sun meets lets through, and its depth in the alpha
       (a float, so not where a GPU cannot draw to those) */
    const WATER_MAP_SIZE = 1024;
    const glassOn = shadowOn && renderer.extensions.has("EXT_color_buffer_float");
    const glassRT = () => new THREE.WebGLRenderTarget(glassOn ? WATER_MAP_SIZE : 1, glassOn ? WATER_MAP_SIZE : 1,
        { type: glassOn ? THREE.FloatType : THREE.UnsignedByteType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    const slotRTs = () => [depthRT(), depthRT(), depthRT(WATER_MAP_SIZE), glassRT()];
    const shadowSlots = [{ rts: slotRTs(), deg: NaN }, null]; /* the second made when first needed */
    /* The map looks along the sun but is laid out on the ground: a point is
     * pushed along the sun ray to the plane y = shadowY0 and its x, z there
     * index the map (an oblique projection), so its texels stay put in the
     * world as the sun moves rather than turning with it, and most edges land
     * on the same texels in the maps either side. Depth is the distance along
     * the ray, as before. All of it is in the camera's projection matrix (the
     * camera itself stays at the origin). */
    const lightCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, SHADOW_RANGE);
    lightCam.matrixWorldAutoUpdate = false;
    lightCam.layers.enable(1); /* LAYER_OVER: water and glass, for their maps (not the glass's filter, LAYER_FILTER) */
    const sunShear = new THREE.Vector2(); /* x, z moved per block up */
    let shadowY0 = 0;
    app.sunMoving = false;
    function shearOf(S, out) {
        const sy = Math.max(S.y, 0.08);
        return out.set(S.x / sy, S.z / sy);
    }
    function aimLight() { shearOf(SUN_DIR, sunShear); }
    /* where p lands on the map's plane, in out.x, out.y */
    function lightUV(p, out) {
        out.x = p.x - (p.y - shadowY0) * sunShear.x;
        out.y = p.z - (p.y - shadowY0) * sunShear.y;
        return out;
    }
    const shadowU = {
        tShadow: { value: shadowSlots[0].rts[0].depthTexture }, tPlant: { value: shadowSlots[0].rts[1].depthTexture },
        tThin: { value: shadowSlots[0].rts[0].texture }, tThin2: { value: shadowSlots[0].rts[0].texture },
        uShadowMat: { value: new THREE.Matrix4() },
        tShadow2: { value: shadowSlots[0].rts[0].depthTexture }, tPlant2: { value: shadowSlots[0].rts[1].depthTexture },
        tWater: { value: shadowSlots[0].rts[2].depthTexture },
        uShadowMat2: { value: new THREE.Matrix4() }, uShadowMix: { value: 0 },
        uShadowTexel: { value: 1 }, uCasOn: { value: 0 }, /* 1: the second maps are the four cascades, else the sun's next step */
        /* from the point less the eye's place, which a float holds finely far out too: the cascades', and the slots' */
        uCasMat: { value: CAS_R.map(() => new THREE.Matrix4()) }, uCasTexel: { value: CAS_R.map(() => 1) },
        uLiveMat: { value: new THREE.Matrix4() }, uLiveMat2: { value: new THREE.Matrix4() },
        uSun: { value: SUN_DIR },
        tGlass: { value: shadowSlots[0].rts[3].texture }, tGlass2: { value: shadowSlots[0].rts[3].texture },
        uGlassOn: { value: 0 }, /* 1: the maps have glass in them */
    };
    const shadowMeshes = new Map(); /* mesh -> [solid, plant] depth materials, null to hide */
    /* The map is drawn SHADOW_SLACK times wider than the view needs and kept
     * until the view leaves it or it gets that much coarser than needed, so
     * turning and panning mostly reuse it instead of drawing the scene twice
     * more every frame. */
    const SHADOW_SLACK = 1.3;
    const shadowBox = { x: 0, y: 0, H: 0 }; /* light-space centre, half size; H 0 = none */
    /* Up to LIVE1 blocks from the eye the maps alone say what the sun reaches,
     * however far off what is in its way; the bake's windows, one value a
     * corner, take over from LIVE0 on. (With near blockers from the map and
     * far ones from the bake a post's shadow broke off four blocks out.) For
     * that the second slot, while the sun is still, holds four maps in one, a
     * quarter each, of what is within CAS_R[i] of the eye: each some pixels'
     * size at its distance. */
    const casBox = CAS_R.map((_, i) => ({ x: 0, y: 0, H: 0, i, mat: null, deg: NaN }));
    /* A small texture beside the maps, for looks that save many in them: along its foot the flames' (lamps.js),
     * from CELL_Y up for each cascade the farthest depth within a penumbra's reach of each CELL texels. What
     * lies behind that is hidden whichever way one looks: under a roof, most of what is on screen. One texture
     * for both, as the materials use all of the 16 a shader is sure to have. CELL_W, CELL_Y: room for lamps.js's. */
    const CELL = 16, CELLS = CAS_SIZE / CELL, CELL_W = 1728, CELL_Y = 1920, PEN_MAX = 0.6;
    const cellRT = (w, h) => Object.assign(new THREE.WebGLRenderTarget(shadowOn ? w : 1, shadowOn ? h : 1,
        { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false }), { scissorTest: true });
    const cells = cellRT(CELL_W, CELL_Y + 2 * CELLS), cellTmp = [cellRT(CELLS, CELLS), cellRT(CELLS, CELLS)];
    shadowU.tCells = { value: cells.texture };
    const flatScene = new THREE.Scene(), flatCam = new THREE.Camera(), flatQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    flatQuad.frustumCulled = false;
    flatScene.add(flatQuad);
    /* a pass over the part x, y, w, h of a target */
    function drawFlat(mat, to, x, y, w, h) {
        flatQuad.material = mat;
        to.viewport.set(x, y, w, h); to.scissor.copy(to.viewport);
        renderer.setRenderTarget(to);
        renderer.render(flatScene, flatCam);
    }
    const flatMat = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, fragmentShader, depthTest: false, depthWrite: false,
        vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }" });
    /* 24 bits, rounded up */
    const PACK = `vec4 pack(float z) { float v = min(ceil(z * 16777215.0), 16777215.0), a = floor(v / 65536.0), b = floor((v - a * 65536.0) / 256.0); return vec4(a, b, v - a * 65536.0 - b * 256.0, 255.0) / 255.0; }
float unpack(vec3 c) { c = floor(c * 255.0 + 0.5); return (c.x * 65536.0 + c.y * 256.0 + c.z) / 16777215.0; }`;
    const farU = { t: { value: null }, uAt: { value: new THREE.Vector2() }, uStep: { value: new THREE.Vector2() }, uReach: { value: 1 } };
    const farMat = flatMat(farU, `uniform highp sampler2D t;
uniform vec2 uAt;
${PACK}
void main() {
	ivec2 c = ivec2(gl_FragCoord.xy) * ${CELL} + ivec2(uAt);
	float z = 0.0;
	for (int y = 0; y < ${CELL}; y++) for (int x = 0; x < ${CELL}; x++) z = max(z, texelFetch(t, c + ivec2(x, y), 0).r);
	gl_FragColor = pack(z);
}`);
    const reachMat = flatMat(farU, `uniform highp sampler2D t;
uniform vec2 uAt, uStep;
uniform int uReach;
${PACK}
void main() {
	ivec2 c = ivec2(gl_FragCoord.xy - uAt);
	float z = 0.0;
	for (int i = -uReach; i <= uReach; i++) z = max(z, unpack(texelFetch(t, clamp(c + i * ivec2(uStep), 0, ${CELLS - 1}), 0).rgb));
	gl_FragColor = pack(z);
}`);
    function drawFar(rt, b) {
        const x = b.i & 1, y = b.i >> 1;
        farU.t.value = rt.depthTexture;
        farU.uAt.value.set(x * CAS_SIZE, y * CAS_SIZE);
        drawFlat(farMat, cellTmp[0], 0, 0, CELLS, CELLS);
        farU.uReach.value = Math.ceil(PEN_MAX / (2 * b.H / CAS_SIZE) / CELL) + 1;
        farU.t.value = cellTmp[0].texture; farU.uAt.value.set(0, 0); farU.uStep.value.set(1, 0);
        drawFlat(reachMat, cellTmp[1], 0, 0, CELLS, CELLS);
        farU.t.value = cellTmp[1].texture; farU.uAt.value.set(x * CELLS, CELL_Y + y * CELLS); farU.uStep.value.set(0, 1);
        drawFlat(reachMat, cells, x * CELLS, CELL_Y + y * CELLS, CELLS, CELLS);
    }
    /* what the first frame draws with besides the regions' materials (warm.js): on its own, and in the scene */
    app.warmMats = [farMat, reachMat];
    app.warmInScene = [];
    aimLight();
    const stats = { draws: 0, shadows: 0 };
    /* the eye's shade, eased: two 1x1 targets in turn, each frame's from the last's */
    const EYE_TAU = 0.6; /* s */
    const eyeRTs = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
    let eyeIdx = 0, eyeLast = 0, eyeShadows = -1;
    app.eyeSettle = 0;
    const eyeAt = new THREE.Vector3(NaN, 0, 0);
    rayU.tEye.value = eyeRTs[0].texture;
    const eyeScene = new THREE.Scene(), eyeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const eyeU = { tPrev: { value: eyeRTs[0].texture }, uK: { value: 1 } };
    eyeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        uniforms: { tRay: rayU.tRay, uRayMat: rayU.uRayMat, uRayRange: rayU.uRayRange, uEye: { value: camera.position }, ...eyeU },
        vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: EYE_GLSL, depthTest: false, depthWrite: false,
    })));
    app.warmMats.push(eyeScene.children[0].material);
    function renderEyeShade() {
        const now = performance.now();
        /* the first time it starts where it should be */
        const dt = eyeLast ? Math.min(now - eyeLast, 250) / 1000 : Infinity;
        eyeLast = now;
        eyeU.uK.value = 1 - Math.exp(-dt / EYE_TAU);
        eyeU.tPrev.value = eyeRTs[eyeIdx].texture;
        eyeIdx ^= 1;
        renderer.setRenderTarget(eyeRTs[eyeIdx]);
        renderer.render(eyeScene, eyeCam);
        renderer.setRenderTarget(null);
        rayU.tEye.value = eyeRTs[eyeIdx].texture;
        /* the value is on the GPU: after the eye or the sun moves, frames keep
           coming until it has had time to settle */
        if (!eyeAt.equals(camera.position) || app.sunMoving || stats.shadows !== eyeShadows) app.eyeSettle = now + 4000 * EYE_TAU;
        eyeAt.copy(camera.position);
        eyeShadows = stats.shadows;
    }
    function renderShadow() {
        rayU.uRayOn.value = 0;
        if (!app.live || !shadowMeshes.size || SUN_DIR.y < 0) return;
        /* bound where the screen corners' rays meet the target's height (or
         * reach 3x the target distance), seen from the sun */
        const d = camera.position.distanceTo(controls.target);
        const lo = new THREE.Vector3(Infinity, Infinity, 0), hi = new THREE.Vector3(-Infinity, -Infinity, 0);
        const p = new THREE.Vector3(), dir = new THREE.Vector3(), uv = new THREE.Vector3();
        for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
            dir.set(x, y, 0.5).unproject(camera).sub(camera.position).normalize();
            let t = dir.y < -1e-3 ? (controls.target.y - camera.position.y) / dir.y : Infinity;
            t = Math.min(Math.max(t, 0), 3 * d);
            lightUV(p.copy(camera.position).addScaledVector(dir, t), uv);
            lo.min(uv); hi.max(uv);
        }
        const need = THREE.MathUtils.clamp(Math.max(hi.x - lo.x, hi.y - lo.y) * 0.55, 24, 400);
        const y0 = Math.round(controls.target.y);
        const c = lightUV(controls.target, new THREE.Vector3());
        c.x = THREE.MathUtils.clamp((lo.x + hi.x) / 2, c.x - need, c.x + need);
        c.y = THREE.MathUtils.clamp((lo.y + hi.y) / 2, c.y - need, c.y + need);
        const b = shadowBox;
        /* H 0: what is shown changed (tiles came or went), so the shafts' maps
           are stale too; a refit to follow the view leaves those, centred on the eye */
        if (!b.H) for (const sl of rayMaps) sl.deg = NaN;
        if (!(b.H && Math.abs(c.x - b.x) + need <= b.H && Math.abs(c.y - b.y) + need <= b.H &&
              b.H <= need * SHADOW_SLACK * SHADOW_SLACK && Math.abs(y0 - shadowY0) < 16)) {
            /* onto the new plane: u = x - (y - y0) kx grows by kx a block of y0 */
            if (y0 !== shadowY0) {
                c.x += (y0 - shadowY0) * sunShear.x; c.y += (y0 - shadowY0) * sunShear.y;
                shadowY0 = y0;
            }
            const H = need * SHADOW_SLACK, texel = 2 * H / SHADOW_SIZE;
            /* whole texels in the world, not on the plane: an edge is where
               x - y kx = b.x - y0 kx + n texel, so a redrawn map's edges land
               where the last one's did also when y0 moved (flying up or down) */
            const ox = sunShear.x * shadowY0, oy = sunShear.y * shadowY0;
            c.x = Math.round((c.x - ox) / texel) * texel + ox;
            c.y = Math.round((c.y - oy) / texel) * texel + oy;
            Object.assign(b, { x: c.x, y: c.y, H });
            shadowU.uShadowTexel.value = texel;
            for (const sl of shadowSlots) if (sl) sl.deg = NaN;
            for (const c of casBox) c.H = 0;
        }
        /* the sun's arc at the steps either side while it moves, else where it is */
        const d0 = app.sunMoving ? Math.floor(app.lightDeg / SUN_STEP) * SUN_STEP : app.lightDeg;
        const want = app.sunMoving && app.lightDeg > d0 ? [d0, d0 + SUN_STEP] : [d0];
        const got = want.map(d => shadowSlots.find(sl => sl && sl.deg === d));
        for (let i = 0; i < want.length; i++) {
            if (got[i]) continue;
            let k = shadowSlots.findIndex(sl => sl && !got.includes(sl));
            if (k < 0) { k = shadowSlots.indexOf(null); shadowSlots[k] = { rts: slotRTs(), deg: NaN }; }
            got[i] = shadowSlots[k];
            drawShadowMap(got[i], want[i], b);
        }
        const cas = got[1] ? null : cascades(got[0], want[0]);
        shadowU.tShadow.value = got[0].rts[0].depthTexture;
        shadowU.tThin.value = got[0].rts[0].texture;
        shadowU.tPlant.value = got[0].rts[1].depthTexture;
        shadowU.tWater.value = got[0].rts[2].depthTexture;
        shadowU.tGlass.value = got[0].rts[3].texture;
        shadowU.uShadowMat.value.copy(got[0].mat);
        const g2 = got[1] || cas || got[0];
        shadowU.tShadow2.value = g2.rts[0].depthTexture;
        shadowU.tThin2.value = g2.rts[0].texture;
        shadowU.tPlant2.value = g2.rts[1].depthTexture;
        shadowU.tGlass2.value = g2.rts[3].texture;
        shadowU.uGlassOn.value = got[0].glass || (got[1] && got[1].glass) ? 1 : 0;
        shadowU.uCasOn.value = cas ? 1 : 0;
        if (got[1]) shadowU.uShadowMat2.value.copy(g2.mat);
        liveMats(got);
        shadowU.uShadowMix.value = got[1] ? (app.lightDeg - d0) / SUN_STEP : 0;
        if (RAYS > 0) { renderRayMaps(d0, want); renderEyeShade(); }
    }
    const toEye = new THREE.Matrix4();
    function liveMats(got) {
        toEye.makeTranslation(camera.position.x, camera.position.y, camera.position.z);
        shadowU.uLiveMat.value.multiplyMatrices(got[0].mat, toEye);
        shadowU.uLiveMat2.value.multiplyMatrices((got[1] || got[0]).mat, toEye);
        for (const b of casBox) if (b.mat) shadowU.uCasMat.value[b.i].multiplyMatrices(b.mat, toEye);
    }
    /* The slot that `first` leaves free, with the cascades for the sun at deg:
     * each over the part of the view within its reach of the eye, drawn anew
     * when that leaves it (or the slot was needed for the moving sun). */
    function cascades(first, deg) {
        let k = shadowSlots.findIndex(sl => sl !== first);
        if (!shadowSlots[k]) shadowSlots[k] = { rts: slotRTs(), deg: NaN };
        const sl = shadowSlots[k];
        const p = new THREE.Vector3(), dir = new THREE.Vector3(), uv = new THREE.Vector3();
        for (const b of casBox) {
            const R = CAS_R[b.i], lo = new THREE.Vector3(Infinity, Infinity, 0), hi = new THREE.Vector3(-Infinity, -Infinity, 0);
            for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0], []]) {
                p.copy(camera.position);
                if (x !== undefined) p.addScaledVector(dir.set(x, y, 0.5).unproject(camera).sub(camera.position).normalize(), R);
                lightUV(p, uv);
                lo.min(uv); hi.max(uv);
            }
            /* a low sun spreads heights far over the ground: no wider than this, the next one has the rest */
            const need = Math.min(Math.max(hi.x - lo.x, hi.y - lo.y) / 2, 1.4 * R), x = (lo.x + hi.x) / 2, y = (lo.y + hi.y) / 2;
            if (sl.cas === deg && b.H && Math.abs(x - b.x) + need <= b.H && Math.abs(y - b.y) + need <= b.H && b.H <= need * 2) continue;
            /* in steps, so that turning about mostly gives the same texels again */
            const H = R * Math.pow(2, Math.ceil(Math.log2(need * 1.2 / R) * 4) / 4), texel = 2 * H / CAS_SIZE;
            const ox = sunShear.x * shadowY0, oy = sunShear.y * shadowY0;
            Object.assign(b, { x: Math.round((x - ox) / texel) * texel + ox, y: Math.round((y - oy) / texel) * texel + oy, H });
            shadowU.uCasTexel.value[b.i] = texel;
            drawShadowMap(sl, deg, b, b.i);
        }
        sl.cas = deg;
        return sl;
    }
    /* The shafts' own maps (see lightShafts): not the view's, which is fitted
     * to what the view looks at and leaves the air around the eye out of it
     * as the view tilts (lit, by default, so haze came and went), and is laid
     * out on the ground, so that at a low sun air a few blocks up lands far off
     * the map. These look straight down the sun over a square RAY_MAP_H blocks
     * either side of the eye, redrawn once it has moved RAY_MAP_MOVE or the
     * sun a SUN_STEP; two either side while the sun moves, as the view's. */
    const RAY_MAP_SIZE = 1024, RAY_MAP_H = RAY_FAR + 16, RAY_MAP_MOVE = 8;
    const rayCam = new THREE.OrthographicCamera(-RAY_MAP_H, RAY_MAP_H, RAY_MAP_H, -RAY_MAP_H, 0, SHADOW_RANGE);
    const rayMaps = [];
    function rayMapRT() {
        const rt = new THREE.WebGLRenderTarget(RAY_MAP_SIZE, RAY_MAP_SIZE, { format: THREE.RedFormat, generateMipmaps: false });
        rt.depthTexture = new THREE.DepthTexture(RAY_MAP_SIZE, RAY_MAP_SIZE, THREE.UnsignedIntType);
        return rt;
    }
    function drawRayMap(sl, deg) {
        const S = sunAt(deg, new THREE.Vector3());
        /* centred on the eye, snapped so small moves keep the same texels */
        const c = camera.position.clone().divideScalar(RAY_MAP_MOVE).round().multiplyScalar(RAY_MAP_MOVE);
        rayCam.position.copy(c).addScaledVector(S, SHADOW_RANGE / 2);
        rayCam.up.set(0, 1, 0);
        if (Math.abs(S.y) > 0.99) rayCam.up.set(0, 0, 1);
        rayCam.lookAt(c);
        rayCam.updateMatrixWorld();
        sl.mat = new THREE.Matrix4().multiplyMatrices(rayCam.projectionMatrix, rayCam.matrixWorldInverse);
        sl.deg = deg;
        sl.at = c;
        const fog = scene.fog;
        scene.fog = null; sky.visible = false;
        for (const [o] of shadowMeshes) { o.userData.mat = o.material; o.userData.vis = o.visible; }
        for (const [o] of shadowMeshes) if (o.userData.face && o.visible)
            o.material.name === "OPAQUE" ? app.faceCull(o, null, [S.x, S.y, S.z]) : o.geometry.setDrawRange(o.userData.face.q0 * 6, o.userData.quads * 6);
        for (const [o, dm] of shadowMeshes) { o.visible = o.userData.vis && !!dm[0]; if (dm[0]) o.material = dm[0]; }
        renderer.setRenderTarget(sl.rt);
        renderer.render(scene, rayCam);
        renderer.setRenderTarget(null);
        for (const [o] of shadowMeshes) { o.material = o.userData.mat; o.visible = o.userData.vis; }
        scene.fog = fog; sky.visible = true;
    }
    /* the maps' memory given back; they are made again when next drawn */
    app.freeShadows = () => {
        for (const sl of shadowSlots) if (sl) { for (const rt of sl.rts) rt.dispose(); sl.deg = sl.cas = NaN; }
        for (const sl of rayMaps) { sl.rt.dispose(); sl.deg = NaN; }
        shadowBox.H = 0;
    };
    /* tests: the eye's shade as the shafts read it */
    function eyeShade() {
        const b = new Uint16Array(4);
        renderer.readRenderTargetPixels(eyeRTs[eyeIdx], 0, 0, 1, 1, b);
        return THREE.DataUtils.fromHalfFloat(b[0]);
    }
    function renderRayMaps(d0, want) {
        const near = sl => sl.at && Math.max(Math.abs(sl.at.x - camera.position.x), Math.abs(sl.at.y - camera.position.y),
                                             Math.abs(sl.at.z - camera.position.z)) <= RAY_MAP_MOVE;
        const got = want.map(d => rayMaps.find(sl => sl.deg === d && near(sl)));
        for (let i = 0; i < want.length; i++) {
            if (got[i]) continue;
            let sl = rayMaps.find(m => !got.includes(m));
            if (!sl && rayMaps.length < 3) { sl = { rt: rayMapRT(), deg: NaN }; rayMaps.push(sl); }
            if (!sl) sl = rayMaps.find(m => !got.includes(m));
            got[i] = sl;
            drawRayMap(sl, want[i]);
            stats.rayMaps = (stats.rayMaps || 0) + 1;
        }
        rayU.tRay.value = got[0].rt.depthTexture;
        rayU.uRayMat.value.copy(got[0].mat);
        const g2 = got[1] || got[0];
        rayU.tRay2.value = g2.rt.depthTexture;
        rayU.uRayMat2.value.copy(g2.mat);
        rayU.uRayMix.value = got[1] ? (app.lightDeg - d0) / SUN_STEP : 0;
        rayU.uRayRange.value = SHADOW_RANGE;
        rayU.uRayOn.value = 1;
    }
    /* The map pair in slot sl for the sun at deg, over box b (cas: into that quarter, and no water's or glass's):
     * u = x - (y - y0) kx, v = z - (y - y0) kz around its centre, depth from
     * SHADOW_RANGE / 2 before the target along the ray. */
    function drawShadowMap(sl, deg, b, cas = -1) {
        stats.shadows++;
        const S = sunAt(deg, new THREE.Vector3()), k = shearOf(S, new THREE.Vector2());
        const H = b.H, R = SHADOW_RANGE;
        const dz = controls.target.dot(S) + R / 2;
        const M = new THREE.Matrix4().set(
            1 / H, -k.x / H, 0, (k.x * shadowY0 - b.x) / H,
            0, -k.y / H, 1 / H, (k.y * shadowY0 - b.y) / H,
            -2 * S.x / R, -2 * S.y / R, -2 * S.z / R, 2 * dz / R - 1,
            0, 0, 0, 1);
        /* the same handedness as a camera looking down the ray, or the faces
           towards the sun would be culled instead of those away from it */
        if (M.determinant() > 0) for (const i of [1, 5, 9, 13]) M.elements[i] = -M.elements[i];
        lightCam.projectionMatrix.copy(M);
        lightCam.projectionMatrixInverse.copy(M).invert();
        if (cas < 0) { sl.mat = M; sl.deg = deg; sl.cas = NaN; } else { b.mat = M; sl.deg = NaN; }
        const fog = scene.fog;
        scene.fog = null; sky.visible = false;
        for (const [o] of shadowMeshes) { o.userData.mat = o.material; o.userData.vis = o.visible; }
        /* sunward faces only, of the one-sided solid map; cut-outs cast from both sides */
        for (const [o] of shadowMeshes) if (o.userData.face && o.visible)
            o.material.name === "OPAQUE" ? app.faceCull(o, null, [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z]) : o.geometry.setDrawRange(o.userData.face.q0 * 6, o.userData.quads * 6);
        sl.glass = false;
        for (const [o, dm] of shadowMeshes) if (o.userData.vis && dm[3]) sl.glass = glassOn;
        for (const [i, rt] of sl.rts.entries()) {
            if (cas >= 0 ? i > 1 : i === 3 && !sl.glass) continue;
            if (i < 2) {
                const n = cas < 0 ? SHADOW_SIZE : CAS_SIZE, at = [cas < 0 ? 0 : (cas & 1) * n, cas < 0 ? 0 : (cas >> 1) * n, n, n];
                rt.viewport.set(...at); rt.scissor.set(...at); rt.scissorTest = cas >= 0;
            }
            for (const [o, dm] of shadowMeshes) { o.visible = o.userData.vis && !!dm[i]; if (dm[i]) o.material = dm[i]; }
            renderer.setRenderTarget(rt);
            renderer.render(scene, lightCam);
        }
        renderer.setRenderTarget(null);
        for (const [o] of shadowMeshes) { o.material = o.userData.mat; o.visible = o.userData.vis; }
        scene.fog = fog; sky.visible = true;
        if (cas >= 0) { drawFar(sl.rts[0], b); renderer.setRenderTarget(null); }
    }

    Object.assign(app, { CELLS, CELL_Y, PEN_MAX, cells, drawFlat, flatMat, CAS_SIZE, LIVE0, LIVE1, NEAR0, NEAR1, PENUMBRA, PLANT_BIAS, PLANT_CAST, SHADOW_RANGE, SHADOW_SIZE, THIN_NEAR0, THIN_NEAR1,
                       aimLight, eyeShade, renderShadow, shadowBox, shadowMeshes, shadowOn, shadowU, stats });
}
