/*
 * Shadows by lamplight: what stands about the nearest flames and lanterns
 * casts them live.
 *
 * The bake keeps lamplight as one value a corner, so a fence or a table leg
 * by a torch cast next to nothing. Round each of the nearest LAMPS of them
 * (anim.js) six depth maps are drawn, a tile each of one texture, and kept
 * till what is shown changes; the shader takes what a hidden flame gives
 * back out of the baked light, and where it is seen makes up for the bake's
 * blur (LAMP_GLSL). ?lampshadow=0 turns it off, and with it the sheen, the
 * flames' light given back by what they stand before (?sheen= its strength).
 */
import * as THREE from "three";

export function setupLamps(app) {
    const { cells, drawFlat, flatMat, q, renderer, scene, sky, shadowMeshes, camera, stats } = app;
    const LAMPS = 60, TILE = 384, COLS = 3, REACH = 40, NEAR_CELL = 4, NEAR_N = 30, CELL = 4, CELLS = TILE / CELL, WIDE = 6, FOV = 1.2, NEAR = 0.1, FAR = 16, A_FRAME = 1;
    /* off where the maps' texture (6 x COLS by LAMPS / COLS tiles) or the lamps' uniforms might not fit */
    const caps = renderer.capabilities;
    const ON = app.shadowOn && q.get("lampshadow") !== "0" && caps.maxTextureSize >= LAMPS / COLS * TILE && caps.maxFragmentUniforms >= 512;
    /* the light's level by kind of flame, as the game's */
    const LEVEL = [14, 10, 14, 9, 15, 15, 15, 15, 10];
    const rt = new THREE.WebGLRenderTarget(ON ? 6 * COLS * TILE : 1, ON ? LAMPS / COLS * TILE : 1, { format: THREE.RedFormat, generateMipmaps: false });
    rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height, THREE.UnsignedShortType);
    rt.depthTexture.minFilter = rt.depthTexture.magFilter = THREE.NearestFilter;
    rt.scissorTest = true;
    const vec4s = () => Array.from({ length: LAMPS }, () => new THREE.Vector4());
    /* Beside the maps a coarse one of each, a cell for CELL x CELL texels: how far off the nearest edge of
     * anything is, and how near the nearest thing (LAMP_GLSL needs one look at the map where there is none
     * about). It is made once, when the map is. */
    const cellRT = new THREE.WebGLRenderTarget(ON ? 6 * CELLS : 1, ON ? CELLS : 1,
        { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    cellRT.scissorTest = true;
    const lampU = {
        tLamp: { value: rt.depthTexture }, uLamps: { value: 0 },
        /* for the lists of lamps by cell (fillNear): the grid's corner, from the eye; which lamps count, a bit each */
        uLampNear: { value: new THREE.Vector3() }, uLampIn: { value: new THREE.Vector2() },
        uLampAt: { value: vec4s() },   /* from the eye; w its level, and 16 x its place in the texture */
        uLampMid: { value: vec4s() },  /* its block's middle, whence the bake has its distance; w how far it counts */
    };
    /* Which lamps reach into each NEAR_CELL-block cell round the eye, a bit each (two texels a cell), so that a
     * pixel asks only those; beside the maps' cells in their texture, as there is no room for one more. */
    const NEAR_ROW = 24, nearAt = new THREE.Vector2(2 * app.CELLS, app.CELL_Y);
    const nearBits = new Uint32Array(NEAR_ROW * 2 * NEAR_N * Math.ceil(NEAR_N / NEAR_ROW) * NEAR_N);
    const nearTex = new THREE.DataTexture(new Uint8Array(nearBits.buffer), NEAR_ROW * 2 * NEAR_N, Math.ceil(NEAR_N / NEAR_ROW) * NEAR_N);
    let nearKey = "";
    if (ON) { renderer.setRenderTarget(cells); renderer.setRenderTarget(null); } /* made now: the lists may be the first thing written to it */
    /* list's lamps by the cells they reach, when they or the eye's cell have changed */
    function fillNear(list, e) {
        const S = NEAR_CELL, N = NEAR_N, o = [e.x, e.y, e.z].map(v => Math.floor(v / S) - N / 2);
        lampU.uLampNear.value.set(o[0] * S - e.x, o[1] * S - e.y, o[2] * S - e.z);
        const key = o + ";" + list.map(l => l.slot + ":" + l.key).join(";");
        if (key === nearKey) return;
        nearKey = key;
        nearBits.fill(0);
        for (const l of list) {
            const c = [l.cx, l.cy, l.cz], r = LEVEL[l.kind] + 0.05, w = l.slot >> 5, bit = 1 << (l.slot & 31);
            const lo = c.map((v, a) => Math.max(0, Math.floor((v - r) / S) - o[a])), hi = c.map((v, a) => Math.min(N - 1, Math.floor((v + r) / S) - o[a]));
            const off = (a, i) => { const p = (i + o[a]) * S; return Math.max(p - c[a], c[a] - p - S, 0) ** 2; };
            for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) for (let x = lo[0]; x <= hi[0]; x++)
                if (off(0, x) + off(1, y) + off(2, z) < r * r) nearBits[(Math.floor(y / NEAR_ROW) * N + z) * nearTex.image.width + (y % NEAR_ROW) * 2 * N + x * 2 + w] |= bit;
        }
        renderer.copyTextureToTexture(nearAt, nearTex, cells.texture);
    }
    const slots = Array.from({ length: LAMPS }, () => ({ key: "", ver: -1, near: "" }));
    let ver = 0;
    app.lampsStale = () => { ver++; };
    /* the maps' memory given back */
    app.freeLamps = () => { rt.dispose(); for (const s of slots) s.key = ""; };
    /* what is shown within a lamp's reach: its map holds till that changes */
    const nearOf = l => {
        let k = "";
        for (const t of app.map.tiles)
            if (Math.abs(t.x - l.px) < t.half + FAR && Math.abs(t.z - l.pz) < t.half + FAR) k += `${t.x},${t.z},${t.shown},${t.region.mergedOn};`;
        return k;
    };
    const cellU = { value: new THREE.Vector3() }, mats = new Map();
    /* what casts: solids and cut-outs, plants too, but not what is in the flame's own block (a campfire's logs,
     * which reach its edge; a solid face there is the next block's) */
    function lampMat(m) {
        if (m.name !== "OPAQUE" && m.name !== "MASK") return null;
        if (!mats.has(m)) mats.set(m, new THREE.ShaderMaterial({ name: m.name,
            uniforms: { map: { value: m.map }, uCell: cellU }, side: THREE.DoubleSide,
            vertexShader: `attribute vec4 sun;
uniform vec3 uCell;
varying vec3 vRel;
varying vec2 vUv;
varying float vWhole;
void main() {
	vUv = uv;
	vWhole = ${m.name === "OPAQUE" ? "1.0" : `step(abs(sun.a - ${app.LEAF_A.toFixed(4)}), 0.02)`};
	vec4 p = modelViewMatrix * vec4(position, 1.0);
	vRel = p.xyz - uCell;
	gl_Position = projectionMatrix * p;
}`,
            fragmentShader: `uniform sampler2D map;
varying vec3 vRel;
varying vec2 vUv;
varying float vWhole;
void main() {
	if (all(lessThan(abs(vRel), vec3(${m.name === "OPAQUE" ? "0.495" : "0.505"}))) || vWhole < 0.5 && texture2D(map, vUv).a < 0.5) discard;
	gl_FragColor = vec4(1.0);
}` }));
        return mats.get(m);
    }
    /* m's region goes */
    app.dropLampMat = m => { if (mats.has(m)) mats.get(m).dispose(); mats.delete(m); };
    const cam = new THREE.Camera();
    cam.matrixWorldAutoUpdate = false;
    /* face f: along axis f >> 1, + or -; the other two axes in turn are the tile's x and y */
    const proj = Array.from({ length: 6 }, (_, f) => {
        const a = f >> 1, s = f & 1 ? -1 : 1, row = i => [0, 1, 2].map(c => (c === i ? 1 : 0)), side = i => row(i).map(v => v / FOV);
        const w = row(a).map(v => v * s), A = (FAR + NEAR) / (FAR - NEAR), B = -2 * FAR * NEAR / (FAR - NEAR);
        return new THREE.Matrix4().set(...side((a + 1) % 3), 0, ...side((a + 2) % 3), 0, ...w.map(v => v * A), B, ...w, 0);
    });
    const FACE_DIR = `vec3 dirOf(int f, vec2 u) {
	float s = (f & 1) == 1 ? -1.0 : 1.0;
	return f < 2 ? vec3(s, u) : f < 4 ? vec3(u.y, s, u.x) : vec3(u, s);
}`;
    const rowU = { value: 0 };
    /* a face's depth is linear over anything flat: an edge or a crease is where it bends */
    const cellMat = flatMat({ tLamp: { value: rt.depthTexture }, uRow: rowU }, `uniform highp sampler2D tLamp;
uniform int uRow;
void main() {
	ivec2 at = ivec2(gl_FragCoord.xy), c = at % ${CELLS};
	int f = at.x / ${CELLS};
	ivec2 o = ivec2(f + 6 * (uRow % ${COLS}), uRow / ${COLS}) * ${TILE};
	float edge = 0.0, near = 1e9;
	for (int y = 0; y < ${CELL}; y++) for (int x = 0; x < ${CELL}; x++) {
		ivec2 t = clamp(c * ${CELL} + ivec2(x, y), 1, ${TILE - 2});
		float z = texelFetch(tLamp, o + t, 0).r;
		vec2 b = vec2(texelFetch(tLamp, o + t + ivec2(1, 0), 0).r + texelFetch(tLamp, o + t - ivec2(1, 0), 0).r,
		              texelFetch(tLamp, o + t + ivec2(0, 1), 0).r + texelFetch(tLamp, o + t - ivec2(0, 1), 0).r) - 2.0 * z;
		if (max(abs(b.x), abs(b.y)) > 3.6e-5) edge = 1.0;
		vec2 u = ((vec2(t) + 0.5) / ${TILE / 2}.0 - 1.0) * ${FOV.toFixed(2)};
		near = min(near, ${(2 * FAR * NEAR).toFixed(4)} / (${(FAR + NEAR).toFixed(4)} - (z * 2.0 - 1.0) * ${(FAR - NEAR).toFixed(4)}) * sqrt(1.0 + dot(u, u)));
	}
	gl_FragColor = vec4(edge, floor(min(near / 32.0, 1.0) * 255.0) / 255.0, 0.0, 1.0);
}`);
    const edgeMat = flatMat({ tCell: { value: cellRT.texture }, uRow: rowU }, `uniform highp sampler2D tCell;
uniform int uRow;
${FACE_DIR}
vec2 cellAt(vec3 d) {
	vec3 a = abs(d);
	int x = a.x >= a.y && a.x >= a.z ? 0 : a.y >= a.z ? 1 : 2;
	float m = x == 0 ? a.x : x == 1 ? a.y : a.z, s = x == 0 ? d.x : x == 1 ? d.y : d.z;
	vec2 uv = (x == 0 ? d.yz : x == 1 ? d.zx : d.xy) / m * ${(0.5 / FOV).toFixed(5)} + 0.5;
	return texelFetch(tCell, ivec2(clamp(uv * ${CELLS}.0, 0.0, ${CELLS - 1}.0)) + ivec2((x * 2 + (s < 0.0 ? 1 : 0)) * ${CELLS}, 0), 0).rg;
}
void main() {
	ivec2 at = ivec2(gl_FragCoord.xy) - ivec2(6 * (uRow % ${COLS}), uRow / ${COLS}) * ${CELLS};
	vec2 u = ((vec2(at % ${CELLS}) + 0.5) / ${CELLS / 2}.0 - 1.0) * ${FOV.toFixed(2)};
	int f = at.x / ${CELLS};
	float far = ${WIDE + 1}.0, near = 1.0;
	for (int y = -${WIDE}; y <= ${WIDE}; y++) for (int x = -${WIDE}; x <= ${WIDE}; x++) {
		vec2 c = cellAt(dirOf(f, u + vec2(x, y) * ${(2 * FOV).toFixed(2)} / ${CELLS}.0));
		/* from any point of this cell to any of that */
		if (c.x > 0.5) far = min(far, length(max(abs(vec2(x, y)) - 1.0, 0.0)));
		near = min(near, c.y);
	}
	gl_FragColor = vec4(far / 8.0, near, 0.0, 1.0);
}`);
    if (ON) app.warmMats.push(cellMat, edgeMat);
    function drawEdges(row) {
        rowU.value = row;
        drawFlat(cellMat, cellRT, 0, 0, 6 * CELLS, CELLS);
        drawFlat(edgeMat, cells, 6 * (row % COLS) * CELLS, Math.floor(row / COLS) * CELLS, 6 * CELLS, CELLS);
    }
    function drawLamp(row, l) {
        stats.lamps = (stats.lamps || 0) + 1;
        cam.matrixWorld.makeTranslation(l.px, l.py, l.pz);
        cam.matrixWorldInverse.makeTranslation(-l.px, -l.py, -l.pz);
        cellU.value.set(l.cx - l.px, l.cy - l.py, l.cz - l.pz);
        for (const [o] of shadowMeshes) {
            const c = o.userData.face;
            if (!c || !o.visible) continue;
            const g = o.parent.position, k = 1 / o.parent.scale.x;
            if (o.material.name === "OPAQUE") app.faceCull(o, [(l.px - g.x) * k, (l.py - g.y) * k, (l.pz - g.z) * k], null);
            else o.geometry.setDrawRange(c.q0 * 6, o.userData.quads * 6);
        }
        for (let f = 0; f < 6; f++) {
            cam.projectionMatrix.copy(proj[f]);
            cam.projectionMatrixInverse.copy(proj[f]).invert();
            rt.viewport.set((f + 6 * (row % COLS)) * TILE, Math.floor(row / COLS) * TILE, TILE, TILE); rt.scissor.copy(rt.viewport);
            renderer.setRenderTarget(rt);
            renderer.render(scene, cam);
        }
        drawEdges(row);
    }
    const frustum = new THREE.Frustum(), vp = new THREE.Matrix4(), ball = new THREE.Sphere(new THREE.Vector3(), 15.5);
    /* lights: the nearest, in order. How much each counts goes by its distance alone: by its rank among
     * them, the shadows of a room of torches came and went with every step. */
    function renderLamps(lights) {
        if (!ON || !app.live) return;
        const e = camera.position, n = Math.min(lights.length, LAMPS), todo = [];
        const far = lights.length > LAMPS ? Math.min(REACH, Math.hypot(lights[LAMPS].x - e.x, lights[LAMPS].y - e.y, lights[LAMPS].z - e.z)) : REACH;
        const list = lights.slice(0, n).map(l => {
            const cx = Math.floor(l.x) + 0.5, cy = Math.floor(l.y - 1e-3) + 0.5, cz = Math.floor(l.z) + 0.5, big = l.kind >= 4 && l.kind < 7, d = Math.hypot(l.x - e.x, l.y - e.y, l.z - e.z);
            return { ...l, cx, cy, cz, px: big ? cx : l.x, py: big ? cy + 0.2 : l.y, pz: big ? cz : l.z, key: `${l.x},${l.y},${l.z}`, w: Math.min(1, Math.max(0, (1 - d / far) / 0.3)) };
        });
        for (const l of list) l.slot = slots.findIndex(s => s.key === l.key);
        const free = slots.map((s, i) => i).filter(i => !list.some(l => l.slot === i));
        for (const l of list) {
            if (l.slot < 0) { l.slot = free.shift(); l.fresh = true; }
            const s = slots[l.slot];
            if (!l.fresh && s.ver === ver) continue;
            l.near = nearOf(l);
            if (l.fresh || l.near !== s.near) todo.push(l); else s.ver = ver;
        }
        if (todo.length) {
            const fog = scene.fog, was = [];
            for (const [o] of shadowMeshes) {
                was.push([o, o.material, o.visible]);
                const m = o.visible && lampMat(o.material);
                o.visible = !!m;
                if (!m) continue;
                o.material = m;
            }
            scene.fog = null; sky.visible = false;
            for (const l of todo.slice(0, A_FRAME)) {
                drawLamp(l.slot, l);
                Object.assign(slots[l.slot], { key: l.key, ver, near: l.near });
                l.fresh = false;
            }
            renderer.setRenderTarget(null);
            for (const [o, m, v] of was) { o.material = m; o.visible = v; }
            scene.fog = fog; sky.visible = true;
            if (todo.length > A_FRAME) app.requestDraw();
        }
        frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        let k = 0;
        const on = [0, 0];
        for (const l of list) {
            ball.center.set(l.cx, l.cy, l.cz);
            if (l.fresh || l.w <= 0 || !frustum.intersectsSphere(ball)) continue; /* lights nothing in view */
            lampU.uLampAt.value[l.slot].set(l.px - e.x, l.py - e.y, l.pz - e.z, LEVEL[l.kind] + 16 * l.slot);
            lampU.uLampMid.value[l.slot].set(l.cx - e.x, l.cy - e.y, l.cz - e.z, l.w);
            on[l.slot >> 5] |= 1 << (l.slot & 31);
            k++;
        }
        lampU.uLamps.value = k;
        lampU.uLampIn.value.set(on[0] >>> 0, on[1] >>> 0);
        if (k) fillNear(list, e);
    }
    /* How much of the lamplight baked here is left, over it (b): by the maps
     * in place of the bake where one of these flames gives it. The bake's sum
     * is 1 - (1 - a)(1 - b)..., so a flame's part comes out by dividing. */
    /* The sheen (?sheen= its strength, 0 = none): every face gives some of a flame's light back towards where the eye
     * would see the flame in it, spread as wide as off a floor of worn boards, more at a slant; none in a shadow. The
     * same for every block: which ones ought to shine is not for the viewer to say. */
    const SHEEN = !ON ? 0 : q.has("sheen") ? Number(q.get("sheen")) : 1, ROUGH = 0.3;
    const LAMP_GLSL = `uniform highp sampler2D tLamp;
uniform int uLamps;
uniform uvec2 uLampIn;
uniform vec3 uLampNear;
uniform vec4 uLampAt[${LAMPS}], uLampMid[${LAMPS}];
varying float vLampBaked;
float gSheen = 0.0;
/* the flame at l off a face, seen from the eye (both from vEye) */
float sheen(vec3 N, vec3 l) {
	vec3 L = normalize(l), V = normalize(-vEye), H = normalize(L + V);
	float nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0), A = ${(ROUGH * ROUGH).toFixed(5)};
	float g = A / (nh * nh * (A - 1.0) + 1.0);
	return max(g * g - 0.03, 0.0) * (0.14 + 0.86 * pow(1.0 - vh, 3.0)) * smoothstep(0.0, 0.25, dot(N, L));
}
/* what the map has at uv on the face f, along the face's axis */
float lampZ(ivec2 f, vec2 uv) {
	float z = texelFetch(tLamp, ivec2(clamp((uv * ${(0.5 / FOV).toFixed(5)} + 0.5) * ${TILE}.0, 0.0, ${TILE - 1}.0)) + f, 0).r;
	return ${(FAR * NEAR / (FAR - NEAR)).toFixed(5)} / (${(FAR / (FAR - NEAR)).toFixed(5)} - z);
}
/* x: whether the face (plane, see lampHid) is hidden at uv; y: 1 over the depth of what the map has there */
vec2 lampTap(ivec2 f, vec2 uv, vec3 plane, vec3 ends) {
	float z = texelFetch(tLamp, ivec2(clamp((uv * ${(0.5 / FOV).toFixed(5)} + 0.5) * ${TILE}.0, 0.0, ${TILE - 1}.0)) + f, 0).r;
	float m = (${(FAR / (FAR - NEAR)).toFixed(5)} - z) * ${((FAR - NEAR) / (FAR * NEAR)).toFixed(5)}, k = clamp(dot(plane, vec3(uv, 1.0)), ends.x, ends.y);
	return vec2(clamp((m - k * (1.0152 + 0.0203 * k)) * ends.z, 0.0, 1.0), m);
}
/* the first, evenly between the map's texels */
float lampTap4(ivec2 f, vec2 uv, vec3 plane, vec3 ends) {
	const float T = ${(2 * FOV / TILE).toFixed(8)};
	vec2 x = clamp((uv * ${(0.5 / FOV).toFixed(5)} + 0.5) * ${TILE}.0 - 0.5, 0.0, ${TILE - 2}.0), a = floor(x), w = x - a;
	ivec2 t = ivec2(a) + f;
	vec4 z = vec4(texelFetch(tLamp, t, 0).r, texelFetch(tLamp, t + ivec2(1, 0), 0).r, texelFetch(tLamp, t + ivec2(0, 1), 0).r, texelFetch(tLamp, t + 1, 0).r);
	vec4 k = clamp(dot(plane, vec3((a + 0.5) * T - ${FOV.toFixed(2)}, 1.0)) + vec4(0.0, plane.x, plane.y, plane.x + plane.y) * T, ends.x, ends.y);
	vec4 h = clamp(((${(FAR / (FAR - NEAR)).toFixed(5)} - z) * ${((FAR - NEAR) / (FAR * NEAR)).toFixed(5)} - k * (1.0152 + 0.0203 * k)) * ends.z, 0.0, 1.0);
	vec2 e = mix(h.xz, h.yw, w.x);
	return mix(e.x, e.y, w.y);
}
float lampHid(int i, vec3 p, vec3 N) {
	vec3 d = p + N * 0.02 - uLampAt[i].xyz, a = abs(d);
	float D = length(d);
	/* the face it falls on, and all in that face's terms: x, y on it, z out along its axis */
	int x = a.x >= a.y && a.x >= a.z ? 0 : a.y >= a.z ? 1 : 2, row = int(uLampAt[i].w) >> 4;
	vec3 n = N;
	if (x == 0) { d = d.yzx; n = n.yzx; } else if (x == 1) { d = d.zxy; n = n.zxy; }
	ivec2 f = ivec2(x * 2 + (d.z < 0.0 ? 1 : 0) + 6 * (row % ${COLS}), row / ${COLS});
	if (d.z < 0.0) { d.z = -d.z; n.z = -n.z; }
	vec2 uv = d.xy / d.z;
	/* the flame, some way across, blurs what is far from the face and near to it. No edge as near as the
	   nearest thing about could blur: all clear or all hidden, as most is */
	vec2 e = texelFetch(tCells, ivec2((uv * ${(0.5 / FOV).toFixed(5)} + 0.5) * ${CELLS}.0) + f * ${CELLS}, 0).rg;
	f *= ${TILE};
	float by = clamp(e.y * 32.0 / D, 0.05, 1.0), reach = clamp(0.082 * (1.0 - by) / by, 0.02 * D, min(0.08 * D, 0.5));
	if (reach * (1.0 + length(uv)) < e.x * d.z * ${(16 * FOV / 1).toFixed(2)} / ${CELLS}.0) return smoothstep(0.0, 0.02, d.z * 0.985 - 0.02 - lampZ(f, uv));
	/* Taps on a disc across the light's way, each against the face's own plane there: 1 over its depth is
	   linear over the map (plane). On the face itself, lit at a slant, they fell on one another in the map,
	   whose texels, drawn out along the face, then showed as steps. */
	float c = dot(n, d);
	vec3 plane = n / (abs(c) < 1e-3 ? (c < 0.0 ? -1e-3 : 1e-3) : c);
	vec3 ends = vec3(0.7 / d.z, 1.4 / d.z, 50.0 * d.z * d.z);
	const mat2 turn = mat2(-0.73737, 0.67549, -0.67549, -0.73737); /* by the golden angle */
	vec2 o = vec2(1.0, 0.0);
	float sum = 0.0, nb = 0.0, wide = (1.0 + 0.4 * length(uv)) / d.z;
	for (int k = 0; k < 6; k++) {
		vec2 h = lampTap(f, uv + o * (sqrt((float(k) + 0.3) / 5.3) * reach * wide), plane, ends);
		sum += h.x * h.y; nb += h.x;
		o = turn * o;
	}
	if (nb < 1e-3) return 0.0;
	by = clamp(nb / (sum * d.z), 0.05, 1.0); /* how far on the way there what hides it is */
	float R = clamp(0.07 * (1.0 - by) / by, 0.016 * D, reach * 0.85);
	/* enough taps that none shows as a step (fewer where the blur is some pixels wide), the outermost first:
	   where those agree so does the rest */
	float pix = 1.0 / (length(p) * uPixK), px = R * pix, hid = 0.0, w = 0.0;
	int taps = px > 14.0 ? 24 : px > 6.0 ? 16 : 8;
	/* up close, a texel being some pixels and the blur but a few texels: evenly between the texels */
	bool fine = d.z * pix * ${(2 * FOV / TILE).toFixed(6)} > 3.0 && R * wide < ${(9.0 * 2 * FOV / TILE).toFixed(6)};
	if (fine) taps = min(taps, 24);
	float per = 1.0 / float(taps);
	for (int k = 0; k < 24; k++) {
		if (k >= taps) break;
		float r2 = 1.0 - (float(k) + 0.5) * per, g = 1.0 - r2 * r2;
		vec2 u = uv + o * (sqrt(r2) * R * wide);
		hid += g * (fine ? lampTap4(f, u, plane, ends) : lampTap(f, u, plane, ends).x); w += g;
		if (k == 7 && (hid <= 0.0 || hid >= w)) break;
		o = turn * o;
	}
	return hid / w;
}
uint bits(vec4 t) { uvec4 b = uvec4(t * 255.0 + 0.5); return b.r | b.g << 8 | b.b << 16 | b.a << 24; }
float lvlCurve(float l) { return l / (4.0 - 3.0 * l); }
float lampLive() {
	vec3 X = dFdx(vEye), Y = dFdy(vEye), N = cross(X, Y);
	float Nl = length(N);
	if (uLamps == 0 || vLamp < 0.02 || vLampBaked < 0.004 || vPlant > 0.5 || vLeaf > 0.5 || vGlow > 0.0 || Nl < 1e-12) return 1.0;
	N /= Nl;
	if (dot(N, vEye) > 0.0) N = -N;
	float sh = N.y * N.y * (N.y > 0.0 ? 1.0 : 0.5) + N.z * N.z * 0.86 + N.x * N.x * 0.71;
	float base = min(vLampBaked / (sh * 0.88), 0.999), all = 1.0, seen = 1.0, fill = 0.0;
	/* the lamps that give the most here, in order; the first left out is where the others fade to */
	float most[7]; int who[7];
	for (int k = 0; k < 7; k++) { most[k] = 0.0; who[k] = 0; }
	ivec3 cell = ivec3(floor((vEye - uLampNear) * ${(1 / NEAR_CELL).toFixed(4)}));
	if (any(lessThan(cell, ivec3(0))) || any(greaterThan(cell, ivec3(${NEAR_N - 1})))) return 1.0;
	ivec2 list = ivec2(${2 * app.CELLS} + cell.y % ${NEAR_ROW} * ${2 * NEAR_N} + cell.x * 2, ${app.CELL_Y} + cell.y / ${NEAR_ROW} * ${NEAR_N} + cell.z);
	uvec2 near = uvec2(bits(texelFetch(tCells, list, 0)), bits(texelFetch(tCells, list + ivec2(1, 0), 0))) & uLampIn;
	for (int j = 0; j < ${LAMPS}; j++) {
		/* the lowest bit left, by the exponent it has as a float */
		bool second = near.x == 0u;
		uint left = second ? near.y : near.x;
		if (left == 0u) break;
		uint bit = left & (~left + 1u);
		if (second) near.y ^= bit; else near.x ^= bit;
		int i = (floatBitsToInt(float(bit)) >> 23) - 127 + (second ? 32 : 0);
		vec3 d = uLampMid[i].xyz - vEye;
		float D = dot(d, d), e = mod(uLampAt[i].w, 16.0);
		if (D >= e * e) continue;
		D = sqrt(D);
		float l = (e - D) / 15.0;
		fill = max(fill, l * uLampMid[i].w);
		/* a slab's top is level with the middle of a lamp's block beside it, and lit by the flame a little above:
		   cut off at 0, rounding took the lamp in at one pixel and left it out at the next */
		float h = dot(N, d);
		if (h <= -0.03) continue;
		float ndl = max(h, 0.0) / max(D, 1e-3);
		float a = min(lvlCurve(l) * (0.15 + 0.95 * ndl), 0.97) * uLampMid[i].w;
		a *= smoothstep(0.05, 0.11, a / max(base, 0.12)); /* too faint for its shadow to show */
		if (a <= 0.0) continue;
		all *= 1.0 - a;
		int at = i;
		if (a > most[6]) for (int k = 0; k < 7; k++) if (a > most[k]) { float b = most[k]; int c = who[k]; most[k] = a; who[k] = at; a = b; at = c; }
	}
	seen = all;
	for (int k = 0; k < 6; k++) {
		float a = most[k];
		if (a <= 0.0) break;
		float kept = smoothstep(0.0, 0.12, (a - most[6]) / a), dim = lampHid(who[k], vEye, N), hid = dim * kept;
		seen *= (1.0 - a * (1.0 - hid)) / (1.0 - a);
		if (${SHEEN > 0}) gSheen += lvlCurve(clamp((mod(uLampAt[who[k]].w, 16.0) - length(uLampMid[who[k]].xyz - vEye)) / 15.0, 0.0, 1.0)) * uLampMid[who[k]].w * (1.0 - dim) * kept *
			smoothstep(0.03, 0.12, a) * sheen(N, uLampAt[who[k]].xyz - vEye);
	}
	if (all > 0.999) return 1.0;
	/* light bounced into the shadow, as baked */
	float f = 1.0 - 0.3 * lvlCurve(fill), rest = min((1.0 - base) / (all * f), 1.0);
	float now = 1.0 - rest * seen * f;
	/* not much more than baked (a room behind a wall has none of it), nor black: a lit room's walls give some back */
	return clamp(now, base * 0.35, base * 1.12 + 0.004) / base;
}`;
    Object.assign(app, { SHEEN, LAMPS, lampMat, lampU, LAMP_GLSL, LAMPS_ON: ON, renderLamps });
}
