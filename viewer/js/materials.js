/*
 * How the tiles' materials take the light (patchLight, patchCutout, patchWater)
 * and what they leave in the shadow maps (depthMat).
 *
 * COLOR_0 is light x tint as the 2.5D renderer applies it - a multiplier
 * on sRGB texels - at half scale, without the sun; _SUN is what a full sun
 * adds and _SUNWIN the (up to two) stretches of its arc in which far
 * blockers let it through (see src/light.c); _BLK is the block light alone,
 * of which COLOR_0 holds BLOCK_DAY: at night (the sun goes on round under
 * the map, 180-360 degrees) the rest of COLOR_0, the sky's part, dims and
 * the block light comes up to full. _BNC and _BAMP are the sun's bounce
 * off what is around (see BOUNCE). The sun term is added before the GPU's linear maths: every
 * material raises the sum to 2.2 after doubling it; there is no tone
 * mapping. The WATER material drops the texture for a clear, tinted surface
 * with a Fresnel sky reflection and a sun glint, its top rippled by wind
 * waves (?ripple= their steepness, 0 = flat; see RIPPLE).
 *
 * Shade lift (?amb=): shaded faces get AMB_LIFT of their own no-sun light
 * on top, fading out as the sun's share of the light grows, so the shaded
 * side is not so dark while lit faces stay as they were. It is a share of
 * the baked light, not a constant, so biome tint and corner darkening stay
 * as baked.
 */
import * as THREE from "three";
import { CANOPY_A, LIGHT } from "./tile.js";

export function setupMaterials(app) {
    const { BLOCK_DAY, CAS_SIZE, LIVE0, LIVE1, MSAA, NEAR0, NEAR1, PENUMBRA, PLANT_BIAS, PLANT_CAST, SHADOW_RANGE, SHADOW_SIZE, SUN_DIR, SUN_REF,
            SUN_TILT, THIN_NEAR0, THIN_NEAR1, camera, patchFog, q, rayU, shadowU, skyU, sunU, zoomK } = app;
    const AMB_LIFT = 0.6;
    /* light plus the shade lift: weighted by dark / light, which is 1 in full
       shade and small where the sun dominates */
    const LIFT_GLSL = `vec3 shadeLift(vec3 light, vec3 dark) {
	const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
	return light + ${AMB_LIFT.toFixed(2)} * dark * clamp(dot(dark, Y) / max(dot(light, Y), 1e-4), 0.0, 1.0);
}`;
    /* A light-giving block's bright texels (a lantern's flame, not its
       frame) glow on top of the light they get, as much as the block light
       it gives off (its level, in glow) times GLOW, fading with the distance
       from the eye: half at GLOW_D blocks, a tenth at about 4.6x, so a far
       light is a dim point, not a bright one that bloom spreads. Close up it
       fades too, to GLOW_NEAR of it at GLOW_NEAR_D blocks and less, all of
       it from GLOW_FULL_D: a lantern a step away fills much of the view, and
       bloom spread all those bright texels into a haze over the whole frame,
       most of all in the dark. Bright is by the block's own brightest texel
       (vGlowM): 0.27 to 0.93 of it, so crying obsidian's purple glows as a
       froglight's white does.
       A block bright from edge to edge (a froglight, an end rod) is drawn
       otherwise: its face is its texture at EMIT_FULL times its light level
       (GLOW / 5 of it with ?glow=), or the light it gets if more, capped at
       EMIT_FULL (so a dim magma block in the sun stays as sunlit as any).
       Lit by its neighbours (block light up to BLOCK_MAX) and glowing on
       top, all of such a face went over white, a flat white slab that bloom
       spread over everything round it. vGlowArea, how much of the block is
       bright, mixes the two: a lantern keeps the first.
       glow (COLOR_0's alpha, prism's state_t.glow) holds all three: the
       light level (bits 0-3), the bright share in thirds (4-5) and the
       brightest texel's luminance (6-7, of GLOW_M). Faces of blocks that
       give no light skip all of it. ?glow= sets GLOW. */
    const GLOW = q.has("glow") ? Number(q.get("glow")) : 5;
    const EMIT_FULL = 0.6 * GLOW / 5;
    const GLOW_D = 64, GLOW_NEAR = 0.3, GLOW_NEAR_D = 2, GLOW_FULL_D = 16;
    const GLOW_SET = `{ float gv = floor(glow * 255.0 + 0.5), mc = floor(gv / 64.0);
	vGlowL = mod(gv, 16.0) / 15.0;
	vGlowArea = mod(floor(gv / 16.0), 4.0) / 3.0;
	vGlowM = mc < 0.5 ? 0.75 : mc < 1.5 ? 0.30 : mc < 2.5 ? 0.12 : 0.05;
	float d = length(mvPosition.xyz);
	vGlow = vGlowL * mix(${GLOW_NEAR.toFixed(2)}, 1.0, smoothstep(${GLOW_NEAR_D.toFixed(1)}, ${GLOW_FULL_D.toFixed(1)}, d))
		/ (1.0 + pow(d / ${GLOW_D.toFixed(1)}, 1.5)); }`;
    const GLOW_VERT = "attribute float glow;\nvarying float vGlow, vGlowL, vGlowArea, vGlowM;";
    const GLOW_GLSL = "varying float vGlowL, vGlowArea, vGlowM;";
    const GLOW_ADD = `if (vGlowL > 0.0) {
	float mask = smoothstep(0.267 * vGlowM, 0.933 * vGlowM, dot(tex, vec3(0.2126, 0.7152, 0.0722)));
	vec3 cap = tex * ${EMIT_FULL.toFixed(3)};
	vec3 full = max(min(diffuseColor.rgb, cap), cap * vGlowL);
	vec3 part = diffuseColor.rgb + tex * vGlow * ${GLOW.toFixed(2)} * mask;
	diffuseColor.rgb = mix(part, full, vGlowArea);
}`;
    /* The sun at a corner: _SUN while the sun is inside one of the corner's
       windows, eased in and out over SUN_EASE 255ths of the arc (vertex),
       times the face's diffuse (fragment, by its normal; plants as if facing
       up). Each corner switches at its own angle, so shadow edges sweep. */
    const SUN_EASE = 2.5; /* the bake keeps the angles in steps of 4 */
    /* Leaves (_SUN alpha LEAF_A) take the sun as shader packs light foliage:
       on top of the face's own diffuse, light scattered through the leaves
       (subsurface) - LEAF_SIDE of the sun whichever way the face turns, up to
       LEAF_BACK facing away from it, where it shines through - so a canopy
       does not fall apart into cubes each with a dark side. Having passed
       through a leaf the light takes on its colour once more (LEAF_TINT of
       it), which makes the lit side glow gold-green. The bake lets the sun
       through a canopy's outer leaves; their shade is the bake's alone, as
       the near map would cut it up by the leaves' holes. */
    const LEAF_A = 240 / 255;
    const LEAF_SIDE = 0.35;
    const LEAF_BACK = 0.6;
    const LEAF_TINT = 0.6;
    /* Plants (grass, flowers: lit as facing up) get the same light through
       their blades, PLANT_SSS of the sun tinted alike; the bake darkens their
       foot (PLANT_BASE), so a tuft goes from shade at the ground to a lit,
       gold-green tip. */
    const PLANT_SSS = 0.35;
    /* Wind. It comes in slow swells, one after another, like the sea's: crests
       GUST_L blocks apart cross the land downwind (WIND) at GUST_V blocks a
       second, their fronts bent and some stronger than others (gustAt, 0..1).
       What stands out in it (plantSway's mark) leans over downwind, its tip
       by up to WIND_LEAN of its height, and slowly rights itself behind the
       crest; the bent blades catch more light, which is what one sees of
       wind over grass from afar. Leaves stir in the same swells.
       Plants in caves, houses and water sway about where they stand, their
       tips WAVE blocks at most. ?wave= scales both (0 = still). Their shadows
       in the map stand still. While a tile with plants is in view near enough
       that a tip moves a few pixels (swayNear), frames keep coming, WAVE_FPS
       a second; farther off, the whole scene was redrawn for motion under a
       pixel. */
    const WAVE = q.has("wave") ? Number(q.get("wave")) : 0.09, WAVE_FPS = 30;
    const WIND_LEAN = 2.7 * WAVE, GUST_V = 2.3, GUST_L = 24;
    const LEAF_SWAY = [60, 110]; /* blocks off, where leaves come to rest: under a pixel beyond */
    const WAVE_GLSL = `uniform float uTime;
varying vec3 vBend; /* a plant's lean a block up, and blocks up it: see bendUv */
float gGust = 0.0, gLeaf = 0.0; /* for windLight */
float wHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float wNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
const vec2 WIND = vec2(0.8, 0.6);
float gustAt(vec2 p) {
	float along = dot(p, WIND) - uTime * ${GUST_V.toFixed(1)}, across = dot(p, vec2(-WIND.y, WIND.x));
	along += 16.0 * (wNoise(vec2(along / 60.0, across / 34.0)) - 0.5) + 5.0 * (wNoise(vec2(along / 22.0, across / 13.0) + 7.3) - 0.5);
	float crest = 0.5 + 0.5 * cos(along * ${(2 * Math.PI / GUST_L).toFixed(5)});
	float spell = wNoise(vec2(along / 40.0, across / 50.0) + 31.7);
	return crest * (0.55 + 0.45 * smoothstep(0.2, 0.7, spell));
}
/* Leaves, and the vines on them (b 1), by where they are and nothing else:
   blocks that touch share their corners, and must move as one or a crack opens */
vec3 leafSway(vec3 p) {
	float near = 1.0 - smoothstep(${LEAF_SWAY[0]}.0, ${LEAF_SWAY[1]}.0, distance(p, cameraPosition));
	if (near <= 0.0) return vec3(0.0);
	float g = gustAt(p.xz), t = uTime;
	float a = sin(t * 0.8 + dot(p, vec3(0.83, 0.61, 0.47))), b = sin(t * 0.6 + dot(p, vec3(-0.52, 0.74, 0.91)));
	gLeaf = near * (g - 0.35);
	vec2 o = WIND * (0.8 * g + 0.45 * a * (0.5 + 0.5 * g)) + vec2(-WIND.y, WIND.x) * 0.35 * b;
	return vec3(o.x, 0.2 * b, o.y) * near * ${WAVE.toFixed(3)};
}
vec3 sway() {
	vBend = vec3(0.0);
	float b = floor(blk.a * 255.0 + 0.5), w = floor(b * 0.5) / 64.0; /* blocks up the plant */
	bool leaf = abs(sun.a - ${LEAF_A.toFixed(4)}) < 0.02;
	if (!leaf && (b < 0.5 || sun.a > 0.1)) return vec3(0.0); /* of what is no plant b is how wet it is (vWet) */
	vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
	if (leaf || w <= 0.0) return leafSway(p) / length(modelMatrix[0].xyz);
	float ph = dot(p.xz, vec2(0.61, 0.43)), qh = dot(p.xz, vec2(-0.37, 0.83));
	float a = sin(uTime * 1.35 + ph) + 0.4 * sin(uTime * 2.35 + qh);
	float scale = 1.0 / length(modelMatrix[0].xyz);
	if (mod(b, 2.0) < 0.5) {
		vec2 o = WIND * (a * 0.6 + 0.3) * ${WAVE.toFixed(3)} * w;
		return vec3(o.x, -0.1 * abs(a) * ${WAVE.toFixed(3)} * w, o.y) * scale;
	}
	vBend.z = w;
	gGust = gustAt(p.xz + WIND * 1.5 * w); /* the tip follows */
	float soft = 0.55 + 0.9 * wNoise(p.xz * 0.8 + 3.1); /* no two plants bend alike */
	/* a slight tremble on the crest */
	float shake = 0.05 * gGust * sin(uTime * 1.85 + ph * 3.1);
	float lean = ${WIND_LEAN.toFixed(3)} * (0.12 + 0.88 * gGust + shake + 0.04 * sin(uTime * 0.65 + ph)) * soft * (0.7 + 0.3 * min(w, 1.0));
	vec2 o = (WIND + vec2(-WIND.y, WIND.x) * (0.15 * sin(uTime * 0.5 + qh))) * lean * w;
	vBend.xy = o / max(w, 1.0);
	return vec3(o.x, -0.5 * lean * lean * w, o.y) * scale;
}
float windLight() { return 1.0 + 0.12 * gLeaf + 0.34 * (gGust - 0.35) * step(0.5, mod(floor(blk.a * 255.0 + 0.5), 2.0)) * min(floor(blk.a * 127.5 + 0.25) / 48.0, 1.0); }`;
    const waveU = { uTime: { value: 0 } };
    /* Ripples: the water's top tilted by wind waves. WAVES of them, from the
       wind's way as the plants' and spread about it, are summed each frame
       into a texture (wave field, updateWaves) that repeats every WAVE_P
       blocks: each wave a whole number of times across it, running at the
       speed a deep-water wave of its length runs (the phases kept in double
       precision on the CPU). The water reads it twice, the second turned and
       smaller, so no lattice repeats, under drifting calmer and rougher
       patches (noise, not crossed swells: from afar those were stripes too).
       The texture's mips average the slopes away with the distance, and keep
       their spread (the mean square slope, alpha): what a pixel no longer
       resolves widens the sun's glint into a path instead of shimmering.
       Frames keep coming for them (as for plants) only while water in view is
       near enough that the longest is RIPPLE_MOVE_PX or more (rippleNear):
       further off they still show, but stand still once the view does -
       looking down on the map, much of its water (aquifers, ponds under
       trees) is in the view's box but hidden, and kept the frames coming for
       nothing. */
    const RIPPLE = q.has("ripple") ? Number(q.get("ripple")) : 1, RIPPLE_MOVE_PX = 48;
    const WAVE_P = 32, WAVE_TEX = 256, WAVES = 48, RIPPLE_LONG = 9;
    const WAVE_B = [0.73, 0.62]; /* the second reading: its scale, its turn (rad) */
    const waveSet = (() => {
        let seed = 7;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const wind = Math.atan2(0.6, 0.8), out = [], seen = new Set();
        while (out.length < WAVES) {
            const L = 0.7 * Math.pow(RIPPLE_LONG / 0.7, rnd());
            /* about the wind (a few across and against it) */
            const g = Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
            const a = wind + (rnd() < 0.15 ? Math.PI * (rnd() - 0.5) * 2 : 0.55 * g);
            const i = Math.round(WAVE_P / L * Math.cos(a)), j = Math.round(WAVE_P / L * Math.sin(a));
            if ((!i && !j) || seen.has(i + "," + j)) continue;
            seen.add(i + "," + j);
            const k = 2 * Math.PI / WAVE_P * Math.hypot(i, j), Lr = 2 * Math.PI / k;
            out.push({ i, j, k, dx: Math.cos(Math.atan2(j, i)), dz: Math.sin(Math.atan2(j, i)),
                       slope: 0.05 * Math.pow(Lr / 5.3, 0.27) * Math.sqrt(6 / WAVES) * RIPPLE,
                       w: 0.35 * Math.sqrt(9.8 * k), ph: 2 * Math.PI * rnd() });
        }
        return out;
    })();
    let waveRT = null, waveQuad = null, waveCam = null;
    const waveWa = waveSet.map(() => new THREE.Vector4()), waveWb = waveSet.map(w => new THREE.Vector4(w.dx * w.slope, w.dz * w.slope, w.k * w.slope, 0));
    const waveMat = new THREE.ShaderMaterial({
        uniforms: { uWa: { value: waveWa }, uWb: { value: waveWb } },
        vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
        /* rgb: the slope (d/dx, d/dz) and curvature; alpha: the slope squared */
        fragmentShader: `uniform vec4 uWa[${WAVES}], uWb[${WAVES}];
void main() {
	vec2 x = gl_FragCoord.xy * ${(2 * Math.PI / WAVE_TEX).toFixed(8)};
	vec3 g = vec3(0.0);
	for (int n = 0; n < ${WAVES}; n++) {
		float ph = dot(uWa[n].xy, x) - uWa[n].z;
		g += vec3(uWb[n].xy * cos(ph), -uWb[n].z * sin(ph));
	}
	gl_FragColor = vec4(g, dot(g.xy, g.xy));
}`, depthTest: false, depthWrite: false });
    if (RIPPLE > 0) app.warmMats.push(waveMat);
    /* the wave field at t seconds */
    function updateWaves(t) {
        if (!(RIPPLE > 0)) return;
        const r = app.renderer;
        if (!waveRT) {
            waveRT = new THREE.WebGLRenderTarget(WAVE_TEX, WAVE_TEX, { type: THREE.HalfFloatType, depthBuffer: false,
                wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true,
                minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
            waveRT.texture.anisotropy = r.capabilities.getMaxAnisotropy();
            waveQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), waveMat);
            waveQuad.frustumCulled = false;
            waveCam = new THREE.Camera();
            rippleU.tWaves.value = waveRT.texture;
        }
        waveSet.forEach((w, n) => waveWa[n].set(w.i, w.j, (w.w * t + w.ph) % (2 * Math.PI), 0));
        const prev = r.getRenderTarget();
        r.setRenderTarget(waveRT);
        r.render(waveQuad, waveCam);
        r.setRenderTarget(prev);
    }
    /* the surface's slope (d/dx, d/dz) at p, its curvature (the slope's
       divergence) and the spread of the slopes a pixel there takes in, the
       pixel's footprint dx, dy given (callers in a branch have no derivatives) */
    const cB = Math.cos(WAVE_B[1]), sB = Math.sin(WAVE_B[1]);
    const RIPPLE_GLSL = `uniform float uTime, uPixK;
uniform sampler2D tWaves;
float wnoise(vec2 p) {
	vec2 i = floor(p), f = p - i;
	f = f * f * (3.0 - 2.0 * f);
	vec4 h = fract(sin(vec4(dot(i, vec2(127.1, 311.7)), dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7)),
	                        dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7)), dot(i + 1.0, vec2(127.1, 311.7)))) * 43758.5453);
	return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}
vec4 ripple(vec2 p, vec2 dx, vec2 dy) {
	/* calmer and rougher patches, drifting down the wind */
	vec2 d = vec2(0.8, 0.6) * uTime;
	float n = 0.65 * wnoise(p / 53.0 - d * 0.018) + 0.35 * wnoise(p / 19.0 - d * 0.04 + 7.3);
	float gust = 0.3 + 1.1 * smoothstep(0.2, 0.8, n);
	const float ka = ${(1 / WAVE_P).toFixed(6)}, kb = ${(1 / (WAVE_P * WAVE_B[0])).toFixed(6)};
	vec4 a = textureGrad(tWaves, p * ka, dx * ka, dy * ka);
	mat2 M = mat2(${cB.toFixed(5)}, ${sB.toFixed(5)}, ${(-sB).toFixed(5)}, ${cB.toFixed(5)}) * kb;
	vec4 b = textureGrad(tWaves, M * p + vec2(0.37, 0.71), M * dx, M * dy);
	/* the second's slope back into the world's axes; its curvature is the sharper for its scale */
	vec2 sb = vec2(${cB.toFixed(5)} * b.x + ${sB.toFixed(5)} * b.y, ${(-sB).toFixed(5)} * b.x + ${cB.toFixed(5)} * b.y);
	vec3 g = vec3(a.xy * 0.75 + sb * 0.55, a.z * 0.75 + b.z * ${(0.55 / WAVE_B[0]).toFixed(4)});
	float v = 0.5625 * max(a.w - dot(a.xy, a.xy), 0.0) + 0.3025 * max(b.w - dot(b.xy, b.xy), 0.0);
	return vec4(g * gust, v * gust * gust);
}`;
    const rippleU = { uPixK: { value: 0 }, tWaves: { value: null } }; /* blocks per pixel per block away */
    /* Bounce: the sun as the lit faces around a corner reflect it onto it,
       baked (prism's bounce): a colour (_BNC) and how much per unit of the
       sun's height (_BAMP x, coded as there), times the sun's height and gain
       (the moon's by night). Shade picks up the colour of what is around it;
       the bake's flat skylight floor is low to leave it room. It eases off
       towards BOUNCE_CAP (b / (1 + b / cap)): a block shut in by lit faces
       (inside a crown, whatever it is built of) took enough to glow. ?bounce=
       scales it (0 none). */
    const BOUNCE = 6, BOUNCE_CAP = 0.15;
    const BOUNCE_MAX = 0.5, BNC_Q = 7, BAMP_Q = 31; /* as prism's */
    const BOUNCE_GLSL = BOUNCE > 0 ? `
	{
		/* bounce: _BAMP x in bits 0-4, _BNC rgb in 5-7, 8-10, 11-13 (see packBounce) */
		float a = mod(bb, 32.0) * ${(1 / BAMP_Q).toFixed(6)};
		vec3 bnc = mod(floor(bb / vec3(32.0, 256.0, 2048.0)), 8.0);
		float up = max(sin(uSunT * ${(Math.PI / 255).toFixed(6)}), 0.0) * ${Math.cos(SUN_TILT).toFixed(4)};
		float b = a * a * up * ${(BOUNCE_MAX * BOUNCE).toFixed(4)};
		b /= 1.0 + b / ${BOUNCE_CAP.toFixed(4)};
		vColor.rgb += bnc * (b * ${(1 / BNC_Q).toFixed(6)}) * uSunGain;
	}` : "";
    /* how much of the sun gets through the vertex's windows (_SUNWIN) now */
    const SUN_WIN_GLSL = `float sunIn(float a, float b) {
	return a > b ? 0.0 : smoothstep(a - ${SUN_EASE}, a + ${SUN_EASE}, uSunT) * (1.0 - smoothstep(b - ${SUN_EASE}, b + ${SUN_EASE}, uSunT));
}
float sunWindows(vec4 sunwin) {
	vec4 w = floor(sunwin * 255.0 + 0.5);
	/* a window reaching the horizon stays open past it */
	w.xz = mix(w.xz, vec2(-9.0), step(w.xz, vec2(0.0)));
	w.yw = mix(w.yw, vec2(264.0), step(vec2(252.0), w.yw));
	return max(sunIn(w.x, w.y), sunIn(w.z, w.w));
}`;
    /* A face's normal from how its position changes across the pixel. Taken
     * from the position less the camera's (vEye), which is small up close:
     * the world position far out (x 16000) is a float good to a thousandth
     * of a block, as much as it moves across a pixel there, and the normal
     * from it wobbled pixel to pixel - a fine grain over sunlit faces. */
    const FACE_GLSL = `vec3 faceCross() { return cross(dFdx(vEye), dFdy(vEye)); }`;
    /* The light of open flames wavers: the nearest FLAMES of them (set by
     * anim.js, from the eye, w how much brighter or dimmer each is now), on
     * the share of a face's light that is lamplight. */
    const FLAMES = 8;
    const flameU = { uFlame: { value: Array.from({ length: FLAMES }, () => new THREE.Vector4()) }, uFlames: { value: 0 } };
    const FLICKER_GLSL = `uniform vec4 uFlame[${FLAMES}];
uniform int uFlames;
varying float vLamp;
float flicker() {
	if (uFlames == 0 || vLamp < 0.02) return 1.0;
	float k = 0.0, sum = 0.0;
	for (int i = 0; i < ${FLAMES}; i++) {
		if (i >= uFlames) break;
		vec3 d = uFlame[i].xyz - vEye;
		float w = max(1.0 - dot(d, d) / 100.0, 0.0);
		k += w * w * uFlame[i].w;
		sum += w * w;
	}
	/* each goes its own way: many together waver about as much as one, where
	   their plain sum had a whole torch-lit yard flashing */
	return 1.0 + k / sqrt(max(sum, 1.0)) * vLamp;
}`;
    const SUN_VERT = `attribute vec4 sun, sunwin, blk;
attribute float bb;
uniform float uSunT;
uniform vec3 uSunGain, uSkyCol;
uniform float uBlkGain;
${WAVE > 0 ? WAVE_GLSL : "vec3 sway() { return vec3(0.0); }\nfloat windLight() { return 1.0; }"}
centroid varying vec3 vSunAdd, vSunFull, vLampAdd;
varying vec3 vWPos, vEye;
varying float vPlant, vLeaf, vLamp, vLampBaked, vWet; /* the lamplight's share; how much of it is baked here; 1: under water */
${SUN_WIN_GLSL}`;
    /* Daylight drowns lamps out (uBlkGain), but only where there is some: in
     * a dim hall at noon, or at night, the walls within a few blocks of a
     * fire get its light at POOL, day or night. Without, the wall behind a
     * campfire looked as it did with no fire, and the sides of things turned
     * from a room's lamps were darker by day than at night. */
    const POOL = 1.2;
    const SUN_VERT_MAIN = `{
	vec3 sky = max(vColor.rgb - ${BLOCK_DAY.toFixed(2)} * blk.rgb, 0.0) * uSkyCol;
	vSunFull = sun.rgb * uSunGain;
	vSunAdd = vSunFull * sunWindows(sunwin);
	vec3 day = sky + vSunAdd;
	float pool = smoothstep(0.12, 0.42, max(blk.r, max(blk.g, blk.b))) * (1.0 - smoothstep(0.12, 0.42, max(day.r, max(day.g, day.b))));
	vec3 lamp = blk.rgb * mix(uBlkGain, ${POOL.toFixed(2)}, pool);
	vLampAdd = lamp;
	vLampBaked = max(blk.r, max(blk.g, blk.b));
	vColor.rgb = sky + lamp;${BOUNCE_GLSL}
	vec3 all = vColor.rgb + vSunAdd;
	vLamp = max(lamp.r, max(lamp.g, lamp.b)) / max(max(all.r, max(all.g, all.b)), 1e-3);
	{ float wl = windLight(); vColor.rgb *= wl; vSunAdd *= wl; vSunFull *= wl; vLampAdd *= wl; }
	vPlant = 1.0 - sun.a;
	vLeaf = step(abs(sun.a - ${LEAF_A.toFixed(4)}), 0.02);
	vWet = min(mod(floor(blk.a * 255.0 + 0.5), 16.0) / 8.0, 1.0);
	vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
	vEye = vWPos - cameraPosition;
}`;
    /* A leaning plant's quad is a straight slant, a board pushed over. Its
       texture is read a little to the side, as far as takes the slant back to
       a curve: upright at the foot, bending more the higher up, the second
       block of a tall one going on from there. Under a texel or so; the
       atlas's cells have room about them. */
    const BEND_GLSL = WAVE > 0 ? `varying vec3 vBend;
vec2 bendUv() {
	if (vPlant < 0.5 || vBend.z <= 0.0 || dot(vBend.xy, vBend.xy) < 1e-5) return vec2(0.0);
	vec3 X = dFdx(vEye), Y = dFdy(vEye), n = cross(X, Y);
	vec2 t = vec2(n.z, -n.x); /* across the quad, level */
	float tt = dot(t, t), xx = dot(X, X), yy = dot(Y, Y), xy = dot(X, Y), det = xx * yy - xy * xy;
	if (tt < 1e-20 || det < 1e-6 * xx * yy) return vec2(0.0);
	float f = fract(vBend.z), k = vBend.z < 1.0 ? 1.0 - f : -0.5 * f * (1.0 - f);
	vec3 T = vec3(t.x, 0.0, t.y) * (dot(vBend.xy, t) / tt * k);
	float a = dot(T, X), b = dot(T, Y);
	vec2 d = ((a * yy - b * xy) * dFdx(vMapUv) + (b * xx - a * xy) * dFdy(vMapUv)) / det;
	vec2 m = 3.0 / vec2(textureSize(map, 0));
	return clamp(d, -m, m);
}` : "vec2 bendUv() { return vec2(0.0); }";
    const SUN_FRAG = `centroid varying vec3 vSunAdd, vSunFull, vLampAdd;
varying vec3 vWPos, vEye;
varying float vPlant, vLeaf;
uniform vec3 uSun;
uniform float uPlantSss;
${FACE_GLSL}
float sunDiffuse() {
	vec3 N = vec3(0.0, 1.0, 0.0);
	if (vPlant < 0.5) {
		vec3 Nc = faceCross();
		float Nl = length(Nc);
		if (Nl < 1e-9) return 0.0;
		N = Nc / Nl;
		if (dot(N, vEye) > 0.0) N = -N;
	}
	return clamp(dot(N, uSun) / ${SUN_REF}, 0.0, 1.3);
}
/* the sun scattered through a leaf or blade: the light's own colour at
   full strength, LEAF_TINT of it - tinting only ever takes light away. A
   multisampled pixel at a triangle's edge reads its varyings past the
   edge, where they can come out below 0: the ratio made bright specks. */
vec3 throughLeaf(vec3 sa) {
	return mix(vec3(1.0), sa / max(max(sa.r, max(sa.g, sa.b)), 1e-3), ${LEAF_TINT.toFixed(3)});
}
/* The light where the sun adds sl to vc, lamps' light la in it. In the sun
   lamps fill up to full light (0.5) and no further: as a plain sum the sand
   round a lantern was twice as bright as noon, flat white, and bloomed. */
vec3 sunned(vec3 vc, vec3 la, vec3 sl) {
	vec3 day = vc - la + sl, room = max(0.5 - day, 0.0), h = max(1.0 - abs(la - room) / 0.1, 0.0);
	return max(day + max(min(la, room) - h * h * 0.025, 0.0), vc);
}
/* what the sun adds here, sunIn as the corners have it */
vec3 sunLight(vec3 sunIn) {
	vec3 sa = max(sunIn, 0.0);
	if (vPlant > 0.5) return sa * (sunDiffuse() + ${(PLANT_SSS / SUN_REF).toFixed(4)} * uPlantSss * throughLeaf(sa));
	if (vLeaf < 0.5) return sunIn * sunDiffuse();
	vec3 Nc = faceCross();
	float Nl = length(Nc), d = Nl < 1e-9 ? 0.0 : dot(Nc / Nl, uSun);
	if (dot(Nc, vEye) > 0.0) d = -d;
	float sss = ${LEAF_SIDE.toFixed(3)} + ${(LEAF_BACK - LEAF_SIDE).toFixed(3)} * max(-d, 0.0);
	return sa * (max(d, 0.0) + sss * throughLeaf(sa)) / ${SUN_REF};
}`;
    /* A pixel at a triangle's edge is shaded at its centre, which with
     * multisampling may lie outside the triangle: its corners' light is then
     * extrapolated, far past any of them on a sliver seen edge-on, and through
     * the 2.2 power one sample came out a thousand times too bright. With the
     * effects (a half-float target) that sample made the whole pixel white,
     * then bloomed: a short bright line or dot flashing as the view moved, most
     * of all far off at night, where block light differs most between corners.
     * centroid keeps the light inside the triangle.
     * The texture is read there too, or such a pixel takes the texel past the
     * face's own part of it: a row of bright dots of ember along a campfire's
     * logs. The mip level stays by the plain uv, whose steps are even. */
    /* the textures' mip levels by steps this many times a pixel: less than one
     * while a photo averages several samples a pixel (see shoot) */
    const gradK = { value: 1 };
    function useGradK(sh) {
        if (sh.uniforms.uGradK) return;
        sh.uniforms.uGradK = gradK;
        sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uGradK;");
    }
    function centroidColor(sh) {
        useGradK(sh);
        sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\ncentroid varying vec2 vMapIn;")
            .replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapIn = vMapUv;\n#endif");
        sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\ncentroid varying vec2 vMapIn;")
            .replace("#include <map_fragment>", "#ifdef USE_MAP\n\tdiffuseColor *= textureGrad(map, vMapIn, uGradK * dFdx(vMapUv), uGradK * dFdy(vMapUv));\n#endif");
        for (const k of ["vertexShader", "fragmentShader"])
            sh[k] = sh[k].replace(k === "vertexShader" ? "#include <color_pars_vertex>" : "#include <color_pars_fragment>",
                                  "#ifdef USE_COLOR\ncentroid varying vec3 vColor;\n#endif");
    }
    /* Caustics: under water, where the water map says the sun came in wd
     * blocks back along its ray, the ripples there (RIPPLE) focus it: crests
     * act as lenses, more so the deeper (1 / (1 + depth x curvature)), easing
     * back to plain light deep down. The sun's shadows down there wave with
     * them, the map read where the bent ray would have come from. Only where
     * the near shadow map reaches, and only under water (vWet), not on the dry
     * ground the light reaches through a waterfall. */
    const CAUSTIC_GLSL = RIPPLE > 0 ? `uniform sampler2D tWater;
varying float vWet;
vec3 gShift = vec3(0.0);
float caustic() {
	/* not on plants: kelp lit up in patches read as glowing, and a kelp
	   forest's layers each paid for it */
	if (vPlant > 0.5 || vWet < 0.01) return 1.0;
	vec3 sw = (uShadowMat * vec4(vWPos, 1.0)).xyz * 0.5 + 0.5;
	if (max(abs(sw.x - 0.5), abs(sw.y - 0.5)) >= 0.5) return 1.0;
	/* the water map between its texels, of those that have water over this
	   spot: read at the nearest, wd went in steps a texel wide, and every
	   band of light and waving shadow edge with it */
	float ws = float(textureSize(tWater, 0).x), we = 1.0 / ws;
	vec2 wt = sw.xy * ws - 0.5, wf = fract(wt), wc = (floor(wt) + 0.5) * we;
	vec4 w4 = (sw.z - vec4(texture2D(tWater, wc).r, texture2D(tWater, wc + vec2(we, 0.0)).r,
	                       texture2D(tWater, wc + vec2(0.0, we)).r, texture2D(tWater, wc + we).r)) * ${SHADOW_RANGE}.0;
	vec4 wk = vec4((1.0 - wf.x) * (1.0 - wf.y), wf.x * (1.0 - wf.y), (1.0 - wf.x) * wf.y, wf.x * wf.y) * step(0.02, w4);
	float wn = wk.x + wk.y + wk.z + wk.w;
	if (wn < 1e-4) return 1.0;
	float wd = dot(w4, wk) / wn;
	/* in at the edge of the water over it */
	float win = smoothstep(0.0, 0.5, wn) * smoothstep(0.0, 0.5, vWet);
	float fp = distance(cameraPosition, vWPos) * uPixK;
	vec3 r = ripple((vWPos + uSun * wd).xz, vec2(fp, 0.0), vec2(0.0, fp)).xyz;
	float d = min(wd, 8.0);
	gShift = vec3(r.x, 0.0, r.y) * d * 0.25;
	gShift *= win;
	return mix(1.0, clamp(1.0 / max(1.0 + d * 0.6 * r.z, 0.2), 0.0, 4.0), exp(-wd * 0.04) * win);
}` : "float caustic() { return 1.0; }\nvec3 gShift = vec3(0.0);";
    const litMats = new Set();
    app.fullLight = false;
    app.setFullLight = on => {
        if (app.fullLight === on) return;
        app.fullLight = on;
        for (const m of litMats) m.needsUpdate = true;
    };
    function patchLight(mat, shadowed, sunlit) {
        /* how much light falls here, for the exposure (GradeShader), in the
         * target's alpha past 1; where it blends, alpha is for that */
        const LIGHT_OUT = "#include <opaque_fragment>" + (mat.transparent ? "" :
            "\n\tif (gl_FragColor.a >= 1.0) gl_FragColor.a = 1.0 + min(max(lit.r, max(lit.g, lit.b)), 60.0);");
        /* the plain program until the full one is compiled (warm.js), or for good where that is too slow (pace.js) */
        const plain = () => !shadowed || !(mat.userData.full ?? app.fullLight);
        if (shadowed) { litMats.add(mat); mat.addEventListener("dispose", () => litMats.delete(mat)); }
        mat.customProgramCacheKey = () => plain() + mat.onBeforeCompile.toString();
        mat.onBeforeCompile = sh => {
            centroidColor(sh);
            if (sunlit) sh.fragmentShader = sh.fragmentShader
                .replace("#include <map_pars_fragment>", "#include <map_pars_fragment>\n#ifdef USE_MAP\n" + BEND_GLSL + "\n#endif")
                .replace("textureGrad(map, vMapIn,", "textureGrad(map, vMapIn + bendUv(),");
            patchFog(sh);
            Object.assign(sh.uniforms, rayU);
            if (sunlit) Object.assign(sh.uniforms, sunU, waveU, flameU, { uSun: { value: SUN_DIR } });
            if (plain()) {
                if (sunlit) sh.vertexShader = sh.vertexShader
                    .replace("#include <common>", "#include <common>\n" + SUN_VERT)
                    .replace("#include <begin_vertex>", "#include <begin_vertex>\n\ttransformed += sway();")
                    .replace("#include <project_vertex>", "#include <project_vertex>\n\t" + SUN_VERT_MAIN );
                sh.fragmentShader = sh.fragmentShader.replace("#include <common>",
                    "#include <common>\n" + (sunlit ? SUN_FRAG : "const vec3 vSunAdd = vec3(0.0), vLampAdd = vec3(0.0);\nvec3 sunLight(vec3 s) { return s; }\nvec3 sunned(vec3 vc, vec3 la, vec3 sl) { return vc + sl; }") + "\n" + LIFT_GLSL)
                    .replace("#include <color_fragment>",
                    "vec3 tex = diffuseColor.rgb;\n\tvec3 dark = pow(vColor.rgb * 2.0, vec3(2.2));\n\t" +
                    "vec3 lit = shadeLift(pow(sunned(vColor.rgb, vLampAdd, sunLight(vSunAdd)) * 2.0, vec3(2.2)), dark);\n\tdiffuseColor.rgb *= lit;\n\t" + GLOW_ADD)
                    .replace("#include <opaque_fragment>", LIGHT_OUT);
                sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\n" + GLOW_VERT)
                    .replace("#include <project_vertex>", "#include <project_vertex>\n\t" + GLOW_SET);
                sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vGlow;\n" + GLOW_GLSL);
                return;
            }
            Object.assign(sh.uniforms, shadowU, rippleU, app.lampU);
            sh.vertexShader = sh.vertexShader
                .replace("#include <common>", "#include <common>\n" + SUN_VERT + "\n" + GLOW_VERT)
                .replace("#include <begin_vertex>", "#include <begin_vertex>\n\ttransformed += sway();")
                .replace("#include <project_vertex>", `#include <project_vertex>
	${SUN_VERT_MAIN}
	${GLOW_SET}`);
            sh.fragmentShader = sh.fragmentShader
                .replace("#include <common>", `#include <common>
${SUN_FRAG}
varying float vGlow;
${GLOW_GLSL}
${FLICKER_GLSL}
uniform highp sampler2D tCells;
uniform sampler2D tShadow, tPlant, tShadow2, tPlant2, tThin, tThin2;
uniform mat4 uShadowMat, uShadowMat2;
uniform float uShadowTexel, uCasOn, uShadowMix;
uniform mat4 uCasMat[4], uLiveMat, uLiveMat2;
uniform float uCasTexel[4];
${LIFT_GLSL}
float nearDiff(sampler2D map, vec2 uv, float z) { return (z - texture2D(map, uv).r) * ${SHADOW_RANGE}.0; }
${RIPPLE > 0 ? RIPPLE_GLSL : "uniform float uPixK;"}
${app.LAMPS_ON ? app.LAMP_GLSL : "float gSheen = 0.0;\nfloat lampLive() { return 1.0; }"}
${CAUSTIC_GLSL}
float nearHit(float diff, float bias) { return step(bias, diff) * (1.0 - smoothstep(${NEAR0.toFixed(2)}, ${NEAR1.toFixed(2)}, diff)); }
/* a thin blocker's (see THIN_A) shadow is the map's to THIN_NEAR1, as the bake leaves it */
float farOf(float thin) { return mix(${NEAR1.toFixed(2)}, ${THIN_NEAR1.toFixed(2)}, thin); }
float thinHit(float diff, float bias, float thin) {
	return step(bias, diff) * (1.0 - smoothstep(mix(${NEAR0.toFixed(2)}, ${THIN_NEAR0.toFixed(2)}, thin), farOf(thin), diff));
}
/* the solid map's test at one texel centre c; solid stays 1 while
   every texel tested has a blocker in reach (the search's deep shadow) */
float penHit(sampler2D tShadow, vec3 s, vec2 slope, vec2 c, float bias, float thin, inout float solid) {
	float diff = nearDiff(tShadow, c, s.z + dot(slope, c - s.xy));
	solid *= step(bias, diff) * step(diff, farOf(thin));
	return thinHit(diff, bias, thin);
}
/* one tap of the penumbra filter at map offset o: the four solid texels
   around, blended by where o falls between them, so the result moves
   smoothly with the pixel rather than in texel steps */
float penTap(sampler2D tShadow, sampler2D tPlant, vec3 s, vec2 slope, vec2 o, float bias, float thin, inout float solid) {
	vec2 t = (s.xy + o) * ${SHADOW_SIZE}.0 - 0.5, f = fract(t), c = (floor(t) + 0.5) / ${SHADOW_SIZE}.0;
	const float d = 1.0 / ${SHADOW_SIZE}.0;
	float k = mix(mix(penHit(tShadow, s, slope, c, bias, thin, solid), penHit(tShadow, s, slope, c + vec2(d, 0.0), bias, thin, solid), f.x),
	              mix(penHit(tShadow, s, slope, c + vec2(0.0, d), bias, thin, solid), penHit(tShadow, s, slope, c + vec2(d), bias, thin, solid), f.x), f.y);
	/* plants take shade from solid blockers only, not from each other;
	   a blade and a block over the same spot shade it as the block. Their
	   shadow is light: one texel will do. */
	if (vPlant < 0.5) k = max(k, ${PLANT_CAST.toFixed(2)} * nearHit(nearDiff(tPlant, s.xy + o, s.z + dot(slope, o)), bias));
	return k;
}
/* 0..1: how much a blocker that starts less than ${NEAR1} blocks towards the sun hides it, by one map pair */
float nearShadowIn(sampler2D tShadow, sampler2D tPlant, sampler2D tThin, mat4 uShadowMat, float texel) {
	vec3 Nc = faceCross();
	float Nl = length(Nc);
	if (Nl < 1e-9) return 0.0;
	vec3 N = Nc / Nl;
	if (dot(N, uSun) < 0.0) N = -N;
	/* A plant is not in the solid map, so it has no face of its own to keep
	   clear of: no plane for it, a step towards the sun and a small bias
	   (PLANT_BIAS) for the ground at its foot. Swaying bent each blade's
	   quad, its two triangles took planes of their own that ran into the
	   ground under it, and the shade on grass flickered in triangles. */
	if (vPlant > 0.5) N = uSun;
	vec3 s = (uShadowMat * vec4(vWPos + N * texel * 1.5, 1.0)).xyz * 0.5 + 0.5;
	float edge = max(abs(s.x - 0.5), abs(s.y - 0.5)) * 2.0;
	if (edge >= 1.0) return 0.0;
	/* a lit face meets itself in the map: compare each tap with this
	   face's own plane there (its depth slope across the map), plus a
	   little */
	vec3 sx = 0.5 * (mat3(uShadowMat) * dFdx(vEye)), sy = 0.5 * (mat3(uShadowMat) * dFdy(vEye));
	float det = sx.x * sy.y - sx.y * sy.x;
	vec2 slope = vPlant < 0.5 && abs(det) > 1e-14 ? vec2(sx.z * sy.y - sx.y * sy.z, sx.x * sy.z - sx.z * sy.x) / det : vec2(0.0);
	float bias = vPlant > 0.5 ? ${PLANT_BIAS.toFixed(2)} : 0.01 + texel * 0.5;
	s.xy += (mat3(uShadowMat) * gShift).xy * 0.5; /* under rippling water (caustic) */
	float texelUv = 1.0 / ${SHADOW_SIZE}.0;
	float perBlock = 1.0 / (texel * ${SHADOW_SIZE}.0); /* uv per block */
	float fade = 1.0 - smoothstep(0.85, 1.0, edge);
	/* four taps across a pixel or a texel, whichever is larger: from
	   LIVE0 on a block is a few pixels */
	float foot = distance(cameraPosition, vWPos) * uPixK * perBlock, farK; /* map uv per pixel */
	{
		float r = max(0.35 * foot, 0.7 * texelUv);
		vec2 o0 = vec2(r, 0.5 * r), o1 = vec2(-0.5 * r, r);
		/* thin (THIN_A) if any tap's nearest blocker is: those shade
		   twice as far, the canopy over grass most of all */
		float th = step(0.5, max(max(textureLod(tThin, s.xy + o0, 0.0).r, textureLod(tThin, s.xy + o1, 0.0).r),
		                         max(textureLod(tThin, s.xy - o0, 0.0).r, textureLod(tThin, s.xy - o1, 0.0).r)));
		float solid = 1.0;
		farK = 0.25 * (penTap(tShadow, tPlant, s, slope, o0, bias, th, solid) + penTap(tShadow, tPlant, s, slope, o1, bias, th, solid) +
		               penTap(tShadow, tPlant, s, slope, -o0, bias, th, solid) + penTap(tShadow, tPlant, s, slope, -o1, bias, th, solid));
		farK = max(farK, solid);
	}
	return farK * fade;
}
/* The sun through stained glass here, by the glass maps: its colour patches,
   which move with the sun. The bake has one colour a corner, the mean of all
   the glass the sun comes through in a day - many panes' is nearly white - so
   where the map has glass the sun is taken back to its own colour first. */
uniform sampler2D tGlass, tGlass2;
uniform float uGlassOn;
uniform vec3 uSunGain;
vec4 glassIn(sampler2D tGlass, mat4 uShadowMat) {
	vec3 s = (uShadowMat * vec4(vWPos, 1.0)).xyz * 0.5 + 0.5;
	if (max(abs(s.x - 0.5), abs(s.y - 0.5)) >= 0.5) return vec4(0.0);
	float n = float(textureSize(tGlass, 0).x), d = 1.0 / n;
	vec2 t = s.xy * n - 0.5, f = fract(t), c = (floor(t) + 0.5) * d;
	vec4 sum = vec4(0.0);
	for (int i = 0; i < 4; i++) {
		vec2 o = vec2(float(i & 1), float(i >> 1));
		vec4 g = textureLod(tGlass, c + o * d, 0.0);
		vec2 w = mix(1.0 - f, f, o);
		/* in front of it by more than the pane itself */
		if (g.a > 0.0 && (s.z - g.a) * ${SHADOW_RANGE}.0 > 0.3) sum += vec4(g.rgb, 1.0) * (w.x * w.y);
	}
	return sum;
}
vec3 throughGlass(vec3 sl) {
	vec4 g = glassIn(tGlass, uShadowMat);
	if (uShadowMix > 0.0) g = mix(g, glassIn(tGlass2, uShadowMat2), uShadowMix);
	if (g.a <= 0.0) return sl;
	vec3 white = vec3(${LIGHT.SUN_COL.map(c => (c / LIGHT.SUN_COL[0]).toFixed(4)).join(", ")}) * uSunGain, k = sl / max(white, 1e-4);
	return mix(sl, white * max(k.r, max(k.g, k.b)) * g.rgb / g.a, g.a);
}
float nearShadow() {
	float a = nearShadowIn(tShadow, tPlant, tThin, uShadowMat, uShadowTexel);
	return uShadowMix > 0.0 ? mix(a, nearShadowIn(tShadow2, tPlant2, tThin2, uShadowMat2, uShadowTexel), uShadowMix) : a;
}
/* ---- live shadows: everything in the sun's way, by the maps alone ----
   A map here is M (from vEye), texel its texel in blocks, n texels a side,
   at.xy + at.z * uv where it lies in the texture. */
const float PEN_MAX = ${app.PEN_MAX.toFixed(2)}, PLANT_FAR = 10.0;
struct Live { vec3 s; vec2 slope; float bias, texel, n; vec3 at; bool two; }; /* two: in the second pair of maps */
vec3 gEx, gEy; /* vEye's steps a pixel: taken once, outside any branch */
Live liveMap(mat4 M, float texel, float n, vec3 at, bool two, vec3 N) {
	Live m;
	m.s = (M * vec4(vEye + N * texel * 1.5, 1.0)).xyz * 0.5 + 0.5;
	/* as nearShadowIn: each tap against this face's own plane there */
	vec3 sx = 0.5 * (mat3(M) * gEx), sy = 0.5 * (mat3(M) * gEy);
	float det = sx.x * sy.y - sx.y * sy.x;
	m.slope = vPlant < 0.5 && abs(det) > 1e-14 ? vec2(sx.z * sy.y - sx.y * sy.z, sx.x * sy.z - sx.z * sy.x) / det : vec2(0.0);
	m.s.xy += (mat3(M) * gShift).xy * 0.5;
	m.bias = vPlant > 0.5 ? ${PLANT_BIAS.toFixed(2)} : 0.01 + texel * 0.5;
	m.texel = texel; m.n = n; m.at = at; m.two = two;
	return m;
}
/* hidden from all within a penumbra's reach (see drawFar), so that no look at the map would find sun */
bool liveDeep(Live m, int k) {
	vec3 c = floor(texelFetch(tCells, ivec2(clamp(m.s.xy, 0.0, 0.9999) * ${app.CELLS}.0) + ivec2(k & 1, k >> 1) * ${app.CELLS} + ivec2(0, ${app.CELL_Y}), 0).rgb * 255.0 + 0.5);
	return (m.s.z - length(m.slope) * max(PEN_MAX / (m.texel * m.n), 2.0 / m.n) - (c.x * 65536.0 + c.y * 256.0 + c.z) / 16777215.0) * ${SHADOW_RANGE}.0 > m.bias;
}
/* how far towards the sun the map's surface at offset o lies, blocks */
float liveDiff(Live m, vec2 o) {
	vec2 uv = m.at.xy + m.at.z * (m.s.xy + o);
	return (m.s.z + dot(m.slope, o) - (m.two ? textureLod(tShadow2, uv, 0.0).r : textureLod(tShadow, uv, 0.0).r)) * ${SHADOW_RANGE}.0;
}
float livePlant(Live m, vec2 o) {
	vec2 uv = m.at.xy + m.at.z * (m.s.xy + o);
	return (m.s.z + dot(m.slope, o) - (m.two ? textureLod(tPlant2, uv, 0.0).r : textureLod(tPlant, uv, 0.0).r)) * ${SHADOW_RANGE}.0;
}
/* Solids near and far shade apart, FAR_D blocks the line between: a post before
   a tower has a sharp shadow in the tower's soft one, which wants a coarser map.
   What of either hides at o, of what there is to (the near ones: all that the
   far ones leave), blended between the four texels around. The far ones from a
   block nearer: in the coarser map one at the line may lie short of it, and
   was in neither, a patch of sun. */
const float FAR_D = 8.0;
vec2 liveTap(Live m, vec2 o, bool far) {
	vec2 t = (m.s.xy + o) * m.n - 0.5, f = fract(t), c = (floor(t) + 0.5) / m.n - m.s.xy;
	float d = 1.0 / m.n;
	vec4 h = vec4(liveDiff(m, c), liveDiff(m, c + vec2(d, 0.0)), liveDiff(m, c + vec2(0.0, d)), liveDiff(m, c + vec2(d)));
	vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y), hf = step(far ? FAR_D - 1.0 : FAR_D, h);
	/* the far ones, and with them what is nearer of the rest */
	return far ? vec2(dot(w, hf), dot(w, step(m.bias, h) * (1.0 - hf))) : vec2(dot(w, step(m.bias, h) * (1.0 - hf)), dot(w, 1.0 - hf));
}
/* What is in the way about, by its mean distance in blocks, 0 without any:
   near solids, far ones and plants. False: solids are, all about. */
float gSolid, gFar, gPlant;
bool liveFind(Live m, int n) {
	float R = max(PEN_MAX / (m.texel * m.n), 2.0 / m.n), ns = 0.0;
	vec2 near = vec2(0.0), far = vec2(0.0), plant = vec2(0.0);
	/* the last five just about the point: a narrow tip can lie between the rest */
	for (int i = 0; i < 25; i++) {
		int c = i - n;
		if (c > 4) break;
		float a = float(i) * 2.39996, r = c < 0 ? sqrt((float(i) + 0.5) / float(n)) : 0.0;
		vec2 o = c < 0 ? vec2(cos(a), sin(a)) * r * R :
			c == 4 ? vec2(0.0) : vec2(float(c & 1) * 2.0 - 1.0, float(c >> 1) * 2.0 - 1.0) * 1.6 / m.n;
		float d = liveDiff(m, o), reach = 0.02 + 2.0 * m.texel - r * PEN_MAX;
		if (d > m.bias) {
			ns += 1.0;
			/* only what is far enough off to reach here with its penumbra, faded
			   in: taken or not, the radius jumped and left dots and hard steps */
			float w = c < 0 ? smoothstep(-0.12, 0.12, reach + d * ${PENUMBRA}) : 1.0;
			if (d < FAR_D) near += vec2(d, 1.0) * w; else far += vec2(d, 1.0) * w;
		} else if (vPlant < 0.5) {
			d = livePlant(m, o);
			if (d > m.bias && d < PLANT_FAR && reach + d * ${PENUMBRA} > 0.0) plant += vec2(d, 1.0);
		}
	}
	gSolid = near.y > 1e-3 ? near.x / near.y : 0.0;
	gFar = far.y > 1e-3 ? far.x / far.y : 0.0;
	gPlant = plant.y > 0.0 ? plant.x / plant.y : 0.0;
	return ns < float(n + 5);
}
float penOf(float d) { return min(0.01 + d * ${PENUMBRA}, PEN_MAX); }
/* Taps count less towards the penumbra's rim: with all alike, a shadow began
   and ended in a step where the first of them met it */
/* near: x hidden of y there is to; far: x hidden, y the near ones' share of the rest */
vec2 liveBlur(Live m, float pen, bool far) {
	float R = max(pen, 2.0 * m.texel) / (m.texel * m.n);
	vec2 k = vec2(0.0), c = vec2(0.0);
	/* fewer where it is a pixel or two wide; anywhere else they showed the
	   texels' steps, and across many texels 16 showed as many edges */
	int n = R * m.texel * m.n < 2.0 * length(vEye) * uPixK ? 5 : pen > 6.0 * m.texel ? 40 : 16;
	for (int i = 0; i < 40; i++) {
		if (i >= n) break;
		float a = float(i) * 2.39996, r2 = (float(i) + 0.5) / float(n);
		vec2 h = liveTap(m, vec2(cos(a), sin(a)) * sqrt(r2) * R, far);
		k += (1.0 - r2) * h;
		/* mostly by the closest: farther ones meet the shadow of the block beside */
		if (far) c += vec2(h.y, 1.0 - h.x) / (r2 * r2 + 1e-3);
	}
	k *= 2.0 / float(n);
	return far ? vec2(k.x, c.y > 1e-3 ? min(c.x / c.y, 1.0) : 0.0) : k;
}
/* the plants' shade, theirs from gPlant blocks off */
float livePlants(Live m) {
	float R = max(0.01 + gPlant * ${PENUMBRA}, 1.4 * m.texel) / (m.texel * m.n), k = 0.0;
	for (int i = 0; i < 12; i++) {
		float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 12.0), p = livePlant(m, vec2(cos(a), sin(a)) * r * R);
		k += step(m.bias, p) * (1.0 - smoothstep(0.6 * PLANT_FAR, PLANT_FAR, p));
	}
	return k * ${PLANT_CAST.toFixed(2)} / 12.0;
}
Live casMap(int i, vec3 N) { return liveMap(uCasMat[i], uCasTexel[i], ${CAS_SIZE}.0, vec3(float(i & 1), float(i >> 1), 1.0) * 0.5, true, N); }
float casEdge(int i) { vec2 c = abs((uCasMat[i] * vec4(vEye, 1.0)).xy); return max(c.x, c.y); }
/* x: 0..1 how much the sun is hidden; y: how far to go by that rather than the bake */
vec2 liveShadow() {
	gEx = dFdx(vEye); gEy = dFdy(vEye);
	float on = 1.0 - smoothstep(${LIVE0}.0, ${LIVE1}.0, length(vEye));
	if (on <= 0.0 || vLeaf > 0.5) return vec2(0.0);
	vec3 Nc = cross(gEx, gEy);
	float Nl = length(Nc);
	if (Nl < 1e-12) return vec2(0.0);
	vec3 N = Nc / Nl;
	if (vPlant > 0.5) N = uSun;
	else {
		if (dot(N, vEye) > 0.0) N = -N;
		if (dot(N, uSun) < 0.004) return vec2(1.0, on); /* turned from the sun, or edge on to it to within a float's noise */
	}
	bool cas = uCasOn > 0.5;
	/* the cascade, the finest that has the point */
	int k = 3;
	float e = 0.0;
	if (cas) {
		float e0 = casEdge(0), e1 = casEdge(1), e2 = casEdge(2);
		k = e0 < 0.93 ? 0 : e1 < 0.93 ? 1 : e2 < 0.93 ? 2 : 3;
		if (k == 3) e = casEdge(3);
	} else { vec2 c = abs((uLiveMat * vec4(vEye, 1.0)).xy); e = max(c.x, c.y); }
	on *= 1.0 - smoothstep(0.8, 0.93, e);
	if (on <= 0.0) return vec2(0.0);
	/* one map, or while the sun moves the two either side of it */
	float sum = 0.0;
	for (int i = 0; i < 2; i++) {
		float w = i == 0 ? (cas ? 1.0 : 1.0 - uShadowMix) : (cas ? 0.0 : uShadowMix);
		if (w <= 0.0) continue;
		Live m;
		if (cas) m = casMap(k, N);
		else if (i == 0) m = liveMap(uLiveMat, uShadowTexel, ${SHADOW_SIZE}.0, vec3(0.0, 0.0, 1.0), false, N);
		else m = liveMap(uLiveMat2, uShadowTexel, ${SHADOW_SIZE}.0, vec3(0.0, 0.0, 1.0), true, N);
		if (cas && liveDeep(m, k)) { sum += w; continue; }
		if (!liveFind(m, length(vEye) * uPixK > 0.03 ? 10 : 20)) { sum += w; continue; }
		float sun = 1.0;
		if (gPlant > 0.0) sun -= livePlants(m);
		vec2 near = gSolid + gFar > 0.0 ? liveBlur(m, penOf(gSolid), false) : vec2(0.0);
		float by = near.y > 1e-3 ? min(near.x / near.y, 1.0) : 0.0;
		if (gFar > 0.0) {
			/* across many texels each tap shows as an edge of its own: from a coarser map */
			float pen = penOf(gFar);
			int j = k;
			if (cas) {
				if (j == 0 && pen > 7.0 * uCasTexel[0] && casEdge(1) < 0.93) j = 1;
				if (j == 1 && pen > 7.0 * uCasTexel[1] && casEdge(2) < 0.93) j = 2;
				if (j == 2 && pen > 7.0 * uCasTexel[2] && casEdge(3) < 0.93) j = 3;
				if (j != k) m = casMap(j, N);
			}
			vec2 far = liveBlur(m, pen, true);
			float open = max(1.0 - far.x, 0.0);
			/* the near ones where the far left little to tell them by: as these taps
			   met them, or that little came out as specks of sun */
			by = mix(far.y, by, smoothstep(0.0, 0.4, near.y));
			sun *= open;
		}
		sun *= 1.0 - by;
		sum += w * (1.0 - sun);
	}
	return vec2(sum, on);
}`)
                .replace("#include <color_fragment>", `vec3 la = vLampAdd * lampLive(), vc = vColor.rgb - vLampAdd + la;
	vec3 dark = pow(vc * 2.0, vec3(2.2));
	float cau = caustic(); /* first: it says where the light bends to (gShift) */
	vec2 live = max(vSunFull.r, max(vSunFull.g, vSunFull.b)) > 0.001 ? liveShadow() : vec2(0.0);
	vec3 lit = dark;
	/* by the maps alone, and by the bake with its near blockers; both where the one goes over into the other */
	if (live.y > 0.0 && live.x < 1.0) {
		vec3 sl = sunLight(vSunFull) * cau;
		if (dot(sl, vec3(1.0)) > 0.0) {
			if (uGlassOn > 0.5) sl = throughGlass(sl);
			lit = mix(pow(sunned(vc, la, sl) * 2.0, vec3(2.2)), dark, live.x);
		}
	}
	if (live.y < 1.0) {
		vec3 sl = sunLight(vSunAdd) * cau, l = dark;
		if (dot(sl, vec3(1.0)) > 0.0) {
			if (uGlassOn > 0.5) sl = throughGlass(sl);
			l = pow(sunned(vc, la, sl) * 2.0, vec3(2.2));
			if (vLeaf < 0.5) l = mix(l, dark, nearShadow());
		}
		lit = mix(l, lit, live.y);
	}
	lit = shadeLift(lit, dark);
	/* of a flame's two crossed planes the one seen edge on is a dark line
	   down the other: left out (across the ground, so from above both stay) */
	if (vGlowL > 0.0 && vGlowM < 0.06 && vGlowArea < 0.1) {
		vec2 fn = faceCross().xz, fv = vEye.xz;
		if (dot(fn, fn) > 0.0 && abs(dot(normalize(fn), normalize(fv))) < 0.25) discard;
	}
	vec3 tex = diffuseColor.rgb;
	diffuseColor.rgb *= lit * flicker();
	if (${app.SHEEN > 0} && la.r + la.g + la.b > 0.0) {
		/* some of the flames' light is taken off all over and given back where they are seen in the face: by how
		   much of it falls there, so that what is dark stays so (light simply laid over was a haze), and the less
		   the more there is, or the wall behind a torch burnt out */
		float G = gSheen * 6.0, S = ${app.SHEEN.toFixed(3)} * G / (G + 1.0), m = max(lit.r, max(lit.g, lit.b));
		vec3 lc = pow(la * 2.0, vec3(2.2));
		lc = pow(max(lc / max(max(lc.r, max(lc.g, lc.b)), 1e-4), 0.03), vec3(0.85)); /* near the flame's own: the white balance moves it once more, and with no blue in it that went olive */
		float q = 26.0 * vLamp * S / (1.0 + 0.5 * m + 0.6 * m * m); /* and never past a brightness that keeps the grain: right by a torch, along its wall, it went white */
		vec3 back = mix(lit, lc * m, 0.35) * (q / (1.0 + 0.25 * q * m)), l0 = lit;
		lit = lit * (1.0 - ${(0.23 * Math.min(app.SHEEN, 1)).toFixed(3)} * vLamp) + back;
		diffuseColor.rgb += (tex * (lit - l0) + back * 0.05) * flicker();
	}
	${GLOW_ADD}`)
                .replace("#include <opaque_fragment>", LIGHT_OUT);
        };
    }

    /* Cut-outs (plants, leaves) as anti-aliased coverage rather than a hard
     * alpha test, which made thin blades flicker as the view turned: mip
     * levels average a blade's alpha below the cut-off, more so the more
     * edge-on it is seen, so whole texels dropped in and out. Alpha is raised
     * with the mip level to keep the coverage the texture has, then sharpened
     * to one pixel's width around the cut-off: crisp up close, a smooth
     * coverage far off. Needs multisampling; without it, the plain test.
     *
     * Plants (_SUN alpha 0) also fade out with distance, gone by
     * PLANT_FADE[1]: past LOD_D[0] a tile may be swapped for its level without
     * plants, and a whole tile's grass popping in or out as the view turned
     * read as flicker too. */
    const CUT_MIP_SCALE = 0.25;
    const PLANT_FADE = [125, 180];
    const PLANT_FADE_GLSL = `uniform float uZoomK;
bool plantFades(float a) { return a < ${(CANOPY_A / 2 / 255).toFixed(4)}; }
float plantFade(vec3 p) { return 1.0 - smoothstep(${PLANT_FADE[0].toFixed(1)}, ${PLANT_FADE[1].toFixed(1)}, distance(p, uEye) * uZoomK); }`;
    function patchCutout(mat, plants) {
        const prev = mat.onBeforeCompile;
        mat.onBeforeCompile = (sh, r) => {
            if (prev) prev(sh, r);
            useGradK(sh);
            if (plants) {
                sh.uniforms.uEye = { value: camera.position };
                sh.uniforms.uZoomK = zoomK;
                if (!/attribute vec4 sun\b/.test(sh.vertexShader))
                    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 sun;");
                sh.vertexShader = sh.vertexShader
                    .replace("#include <common>", `#include <common>\nuniform vec3 uEye;\nvarying float vCutFade;\n${PLANT_FADE_GLSL}`)
                    .replace("#include <project_vertex>", `#include <project_vertex>
	vCutFade = plantFades(sun.a) ? plantFade((modelMatrix * vec4(transformed, 1.0)).xyz) : 1.0;`);
                sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vCutFade;");
            }
            sh.fragmentShader = sh.fragmentShader.replace("#include <alphatest_fragment>", `{
	vec2 tx = vMapUv * vec2(textureSize(map, 0)), dx = uGradK * dFdx(tx), dy = uGradK * dFdy(tx);
	/* the corner of a flame's texel came out as a dot of the colour its clear
	   texels keep for the mip levels, glowing: up close they are just clear */
	if (vGlowL > 0.0 && diffuseColor.a < alphaTest && max(dot(dx, dx), dot(dy, dy)) < 1.0) discard;
	float a = diffuseColor.a * (1.0 + max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy)))) * ${CUT_MIP_SCALE});
	diffuseColor.a = clamp((a - alphaTest) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0)${plants ? " * vCutFade" : ""};
	if (diffuseColor.a <= 0.0) discard;
}`);
        };
        mat.alphaToCoverage = true;
    }

    /* Stained glass, ice: drawn twice, by what glass does to what is behind it
     * and by the light on its own face. First a filter (glassFilter, a child
     * of the mesh over the same geometry, see layerOf) multiplies the scene
     * by the texture's colour: blended over it instead, a bright sky behind a
     * window came through nearly as white as beside it. The colour is
     * deepened by GLASS_SAT, as light through real glass is far more so than
     * the glass's face; the bake does the same to the sun through it (prism's
     * FILT_SAT). Multiplying needs no order between panes. Then the lit face
     * over that, GLASS_FACE of its alpha where the texture is see-through, all
     * of it where it is nearly solid (a window's lead, ice). */
    const GLASS_SAT = 3.2, GLASS_FACE = 0.3;
    /* what a texel of glass lets through, linear */
    const GLASS_GLSL = `vec3 glassTint(vec4 t) {
	vec3 c = mix(vec3(1.0), pow(t.rgb, vec3(1.0 / 2.2)), t.a);
	float m = max(max(c.r, max(c.g, c.b)), 1e-3);
	return pow(c / m, vec3(${GLASS_SAT.toFixed(2)})) * pow(m, 0.8);
}`;
    /* the glass map: that, as the baked light is (to the 1 / 2.2), and the depth */
    function glassDepth(m) {
        return new THREE.ShaderMaterial({
            uniforms: { map: { value: m.map } }, side: THREE.DoubleSide,
            vertexShader: "varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
            fragmentShader: `uniform sampler2D map;
varying vec2 vUv;
${GLASS_GLSL}
void main() { gl_FragColor = vec4(pow(glassTint(texture2D(map, vUv)), vec3(1.0 / 2.2)), gl_FragCoord.z); }`,
        });
    }
    function patchGlass(mat) {
        const prev = mat.onBeforeCompile;
        mat.onBeforeCompile = (sh, r) => {
            if (prev) prev(sh, r);
            sh.fragmentShader = sh.fragmentShader.replace("#include <alphatest_fragment>",
                `diffuseColor.a *= mix(${GLASS_FACE.toFixed(2)}, 1.0, smoothstep(0.55, 0.9, diffuseColor.a));`);
        };
    }
    function glassFilter(mat) {
        return mat.userData.filter ||= new THREE.ShaderMaterial({
            name: "FILTER", side: THREE.DoubleSide, transparent: true, depthWrite: false, fog: true,
            uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), map: { value: mat.map } },
            blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
            blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
            vertexShader: `varying vec2 vUv;
varying float vDepth;
void main() {
	vUv = uv;
	vec4 p = modelViewMatrix * vec4(position, 1.0);
	vDepth = -p.z;
	gl_Position = projectionMatrix * p;
}`,
            fragmentShader: `uniform sampler2D map;
${GLASS_GLSL}
uniform float fogNear, fogFar;
varying vec2 vUv;
varying float vDepth;
void main() {
	vec3 c = glassTint(texture2D(map, vUv));
	/* what is behind far glass is haze already */
	gl_FragColor = vec4(mix(c, vec3(1.0), smoothstep(fogNear, fogFar, vDepth)), 1.0);
	#include <colorspace_fragment>
}`,
        });
    }

    /* With the effects, the scene is drawn in two parts (SplitRenderPass): all
     * but water and glass, then those over it, and water reads the first
     * part's colour and depth (WATER_SCENE_GLSL): what is under it, bent by
     * the ripples and dimmed by the water it is seen through (refraction),
     * and what it mirrors, found by marching the reflected ray through the
     * depth (screen-space reflection; where the ray leaves the screen or
     * finds nothing, the sky). Without the effects it is blended over the
     * scene as before. The sun's (moon's) glint is a sharp core in a softer
     * lobe, so the ripples break it into a glittering path, wherever the
     * bake's windows let the sun reach the water. */
    const WATER_ABS = [0.11, 0.05, 0.04]; /* per block of water looked through */
    /* What is under the water is bent by the swell only: the surface's slopes
       taken over REFR_FOOT blocks at least (the wave field's mips), REFR_K of
       a block's shift per block of depth and unit of slope. The short ripples
       glitter in the mirror and the glint, but bending the bed by each of
       them folded its texels into swirls that squirmed as fast as they run. */
    const REFR_FOOT = q.has("refrfoot") ? Number(q.get("refrfoot")) : 1.1, REFR_K = q.has("refrk") ? Number(q.get("refrk")) : 0.12;
    const SSR_STEPS = 24;
    const waterU = { tScene: { value: null }, tSceneDepth: { value: null }, uSceneOn: { value: 0 },
                     uProj: { value: camera.projectionMatrix },
                     tFull: { value: null }, tFullZ: { value: null }, uFullOn: { value: 0 }, uProjFull: { value: new THREE.Matrix4() } };
    /* For a large photo's tiles the reflections march through the whole view
     * as drawn once at screen size (shotGrab), not the tile: what a tile's
     * water reflects is mostly above it, out of the tile. */
    /* A lamp's light is far beyond what the picture holds of it, so its mirror
     * image, a few percent of that, was next to nothing: at night what is
     * bright in the mirror is LAMP_GAIN times brighter, and drawn out up and
     * down as the small waves (too small to be drawn) do. It is the mirror's
     * own image of the lamp, where it lies and bent as the rest of it;
     * streaks worked out apart from it looked stuck on. ?lamps= scales it. */
    const LAMP_GAIN = 3.5 * (q.has("lamps") ? Number(q.get("lamps")) : 1);
    const WATER_SCENE_GLSL = `uniform sampler2D tScene, tSceneDepth, tFull, tFullZ;
uniform float uSceneOn, uFullOn, uNight;
uniform mat4 uProj, uProjFull;
float sceneZ(vec2 uv) { /* view-space z of what the first part drew there */
	float d = textureLod(tSceneDepth, uv, 0.0).r;
	return uProj[3][2] / (1.0 - 2.0 * d - uProj[2][2]);
}
vec3 toScreen(vec3 v) { vec4 c = uProj * vec4(v, 1.0); return vec3(c.xy / c.w * 0.5 + 0.5, c.w); }
vec3 marchScreen(vec3 v) { vec4 c = (uFullOn > 0.5 ? uProjFull : uProj) * vec4(v, 1.0); return vec3(c.xy / c.w * 0.5 + 0.5, c.w); }
float marchZ(vec2 uv) { return uFullOn > 0.5 ? textureLod(tFullZ, uv, 0.0).r : sceneZ(uv); }
vec3 mirrorAt(vec2 uv) { return uFullOn > 0.5 ? textureLod(tFull, uv, 0.0).rgb : textureLod(tScene, uv, 0.0).rgb; }
vec3 lampAt(vec2 uv) { vec3 c = mirrorAt(uv); return c * smoothstep(0.7, 1.6, max(c.r, max(c.g, c.b))); }
/* the reflected ray from view-space P along R: its colour, and how much to
   trust it (fading at the screen's edges); steps growing with distance. The
   ray is the calm surface's, the colour read as far along Rs, the rippled
   one: rays marched off rippled normals each went their own way, and broke
   the mirror into specks of whatever each happened to hit. */
vec4 reflectScene(vec3 P, vec3 R, vec3 Rs) {
	float dt = 0.3 + 0.012 * -P.z, t = 0.0;
	for (int i = 0; i < ${SSR_STEPS}; i++) {
		t += dt;
		vec3 Q = P + R * t, s = marchScreen(Q);
		if (Q.z > -0.1 || any(lessThan(s.xy, vec2(0.0))) || any(greaterThan(s.xy, vec2(1.0)))) break;
		float dz = marchZ(s.xy) - Q.z;
		if (dz > 0.0 && dz < dt * 1.5 + 0.3) {
			/* passed behind something: halve back to where */
			float a = t - dt, b = t;
			for (int j = 0; j < 5; j++) {
				float m = 0.5 * (a + b);
				vec3 M = P + R * m;
				if (marchZ(marchScreen(M).xy) - M.z > 0.0) b = m; else a = m;
			}
			s = marchScreen(P + Rs * b);
			vec2 e = min(s.xy, 1.0 - s.xy);
			vec3 col = mirrorAt(s.xy);
			if (uNight > 0.0 && ${LAMP_GAIN.toFixed(3)} > 0.0) {
				/* 0.7 blocks up and down where the lamp is */
				float dy = 0.7 * (uFullOn > 0.5 ? uProjFull : uProj)[1][1] * 0.5 / s.z / 4.0;
				vec3 l = lampAt(s.xy);
				for (int j = 1; j <= 4; j++) l += (lampAt(s.xy + vec2(0.0, dy * float(j))) + lampAt(s.xy - vec2(0.0, dy * float(j)))) * (1.0 - float(j) * 0.2);
				col += l * (0.2 * uNight * ${LAMP_GAIN.toFixed(3)});
			}
			return vec4(col, smoothstep(0.0, 0.08, min(e.x, e.y)));
		}
		dt *= 1.15;
	}
	return vec4(0.0);
}`;
    function patchWater(mat) {
        /* a waterlogged block's water lies in the planes of its own faces (a
           stair's side, the post above): pushed back, the solid face wins there
           instead of the two trading pixels as the view moves */
        mat.polygonOffset = true;
        mat.polygonOffsetFactor = 1;
        mat.polygonOffsetUnits = 4;
        mat.onBeforeCompile = sh => {
            centroidColor(sh);
            patchFog(sh);
            Object.assign(sh.uniforms, rayU, waterU);
            sh.uniforms.uNight = skyU.uNight;
            sh.uniforms.uZenith = skyU.uReflHigh;
            sh.uniforms.uHorizon = skyU.uReflLow;
            sh.uniforms.uSkyCol = sunU.uSkyCol;
            sh.uniforms.uBlkGain = sunU.uBlkGain;
            sh.uniforms.uSunT = sunU.uSunT;
            sh.uniforms.uSunGain = sunU.uSunGain;
            sh.uniforms.uSun = { value: SUN_DIR };
            sh.uniforms.uGlint = sunU.uGlint;
            sh.uniforms.uLinBlend = linBlend;
            sh.uniforms.uTime = waveU.uTime;
            Object.assign(sh.uniforms, rippleU);
            sh.vertexShader = sh.vertexShader
                .replace("#include <common>", `#include <common>
varying vec3 vWPos, vEye;
varying float vSunVis;
attribute vec4 blk, sunwin;
uniform vec3 uSkyCol;
uniform float uBlkGain, uSunT;
${SUN_WIN_GLSL}`)
                .replace("#include <project_vertex>", `#include <project_vertex>
	vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
	vEye = vWPos - cameraPosition;
	vSunVis = sunWindows(sunwin);
	vColor.rgb = max(vColor.rgb - ${BLOCK_DAY.toFixed(2)} * blk.rgb, 0.0) * uSkyCol + blk.rgb * uBlkGain;`);
            sh.fragmentShader = sh.fragmentShader
                .replace("#include <common>", `#include <common>
varying vec3 vWPos, vEye;
varying float vSunVis;
${FACE_GLSL}
uniform vec3 uZenith, uHorizon, uSun, uSunGain;
uniform float uLinBlend, uGlint;
${RIPPLE > 0 ? RIPPLE_GLSL : ""}
const float REFR_FOOT = ${REFR_FOOT.toFixed(3)}, REFR_K = ${REFR_K.toFixed(3)};
${WATER_SCENE_GLSL}`)
                /* no texture: the vanilla water texture's pattern read as fake ripples */
                .replace("#include <map_fragment>", "")
                .replace("#include <color_fragment>", `diffuseColor.rgb = pow(vColor.rgb * 2.0, vec3(2.2)) * 0.6;
	vec3 V = normalize(-vEye);
	/* an edge-on or sub-pixel triangle has parallel derivatives: no normal */
	vec3 Nc = faceCross();
	float Nl = length(Nc);
	vec3 N = Nl > 1e-6 ? Nc / Nl : vec3(0.0, 1.0, 0.0);
	/* face the viewer; flipping on N.y made side faces flip per pixel */
	if (dot(N, V) < 0.0) N = -N;
	vec3 N0 = N;
	float rv = 0.0; /* the spread of the slopes under the pixel (see RIPPLE) */
	vec3 Nr = N; /* what bends the view of what is under (see REFR_FOOT) */
${RIPPLE > 0 ? `	/* the top (flowing water's slopes too), seen from above: rippled */
	vec2 wdx = dFdx(vEye.xz), wdy = dFdy(vEye.xz);
	if (N.y > 0.5) {
		vec4 g = ripple(vWPos.xz, wdx, wdy);
		rv = g.w;
		vec3 gr = ripple(vWPos.xz, vec2(max(length(wdx), REFR_FOOT), 0.0), vec2(0.0, max(length(wdy), REFR_FOOT))).xyz;
		Nr = normalize(N - vec3(gr.x, 0.0, gr.y) * N.y);
		N = normalize(N - vec3(g.x, 0.0, g.y) * N.y);
		if (dot(N, V) < 0.02) N = normalize(N + V * (0.02 - dot(N, V)));
	}
` : ""}	/* clear water: mostly see-through looking down, a mirror at grazing angles */
	float cosT = clamp(dot(N, V), 0.0, 1.0);
	float F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
	vec3 R = reflect(-V, N);
	/* a reflection pointing into the water (a ripple's back seen edge on) mirrors the horizon */
	/* low down the horizon as it is that way: a sunset lies on the water under it */
	vec3 sky = mix(mix(uHorizon, hazeAt(R.xz), 0.6), uZenith, clamp(R.y * 1.2, 0.0, 1.0));
	/* the glint: a sharp core in a softer lobe, each widened (and dimmed as
	   much) by the slopes the pixel takes in - a reflection turns twice as
	   far as its normal - so far off it spreads into the sun's path */
	float c = max(dot(R, uSun), 0.0);
	float n1 = 1.0 / (2.0 * rv + 1.0 / 4000.0), n2 = 1.0 / (2.0 * rv + 1.0 / 500.0);
	vec3 glint = uSunGain * (min(pow(c, n1) * 0.03 * n1, 24.0) + pow(c, n2) * 0.0006 * n2) * (0.25 + F) * uGlint * vSunVis;
	if (uSceneOn > 0.5) {
		vec2 uv = gl_FragCoord.xy / vec2(textureSize(tSceneDepth, 0));
		vec3 P = (viewMatrix * vec4(vWPos, 1.0)).xyz;
		/* under it: bent by the ripples, more the deeper; not where the
		   bent ray lands on something in front of the water */
		float deep = max(P.z - sceneZ(uv), 0.0);
		vec3 Nv = mat3(viewMatrix) * (Nr - N0);
		vec2 bend = Nv.xy * min(deep, 3.0) * REFR_K / max(-P.z, 1.0) * uProj[1][1];
		/* eased out where the bent ray lands in shallower water, to none
		   at the waterline: all or nothing tore what stands in the water
		   (seagrass, the shore) into shreds along the ripples */
		vec2 uvB = uv + bend * smoothstep(0.0, 0.6, P.z - sceneZ(uv + bend));
		float zB = sceneZ(uvB);
		if (zB > P.z) { uvB = uv; zB = sceneZ(uv); }
		float path = max(P.z - zB, 0.0) * length(P) / max(-P.z, 1e-3);
		vec3 tr = exp(-path * vec3(${WATER_ABS.map(x => x.toFixed(3)).join(", ")}));
		vec3 under = textureLod(tScene, uvB, 0.0).rgb * tr + diffuseColor.rgb * (1.0 - tr) * 0.5;
		/* looking down, the mirror is a few percent: not worth the march */
		vec3 Rs = R.y > 0.0 ? R : normalize(vec3(R.x, 0.0, R.z) + vec3(0.0, 1e-3, 0.0));
		vec4 r = F > 0.03 ? reflectScene(P, mat3(viewMatrix) * reflect(-V, N0), mat3(viewMatrix) * Rs) : vec4(0.0);
		vec3 mirror = mix(sky, r.rgb, r.a * smoothstep(0.03, 0.06, F));
		diffuseColor = vec4(mix(under, mirror, F) + glint, 1.0);
	} else {
		diffuseColor.rgb = mix(diffuseColor.rgb, sky, F) + glint;
		diffuseColor.a = clamp(mix(0.28, 1.0, F) + dot(glint, vec3(0.33)), 0.0, 1.0);
		/* the effects blend in a linear target, where the same alpha looks much
		   thicker than on the sRGB canvas: thin it to match */
		diffuseColor.a = mix(diffuseColor.a, pow(diffuseColor.a, 2.2), uLinBlend);
	}`);
        };
        /* colour blends as usual; with effects on, the target's alpha is set to
         * 0 where water is in front so the grade can leave water alone. Without
         * them alpha is kept, or the canvas turns see-through there. */
        mat.blending = THREE.CustomBlending;
        mat.blendSrc = THREE.SrcAlphaFactor;
        mat.blendDst = THREE.OneMinusSrcAlphaFactor;
        mat.blendSrcAlpha = THREE.ZeroFactor;
        waterMats.push(mat);
    }
    const waterMats = [];
    const linBlend = { value: 0 }; /* 1 while drawing through the effects */

    /* What each material leaves in the [solid, plant, water] shadow maps: solid
     * geometry its sunward faces, cut-outs both sides past the alpha test
     * (plants, marked by _SUN alpha 0, in the plant map, the rest in the
     * solid one), water its level surface in the water map, glass nothing. The
     * solid map's colour is 1 where
     * the nearest blocker is thin (_SUN alpha THIN_A: a fence, a post), whose
     * shadow the map draws further, to THIN_NEAR1; past that the bake takes
     * it (prism's far_occl). */
    const THIN_A = 191 / 255;
    const THIN_GLSL = `float thinOf(float a) { return a > 0.5 && a < 0.9 ? 1.0 : 0.0; }`;
    const depthMats = new Map();
    function solidDepth() {
        return new THREE.ShaderMaterial({
            vertexShader: `attribute vec4 sun;
varying float vThin;
${THIN_GLSL}
void main() {
	vThin = thinOf(sun.a);
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
            fragmentShader: `varying float vThin;
void main() { gl_FragColor = vec4(vThin, 0.0, 0.0, 1.0); }`,
        });
    }
    function cutoutDepth(m, plants) {
        return new THREE.ShaderMaterial({
            uniforms: { map: { value: m.map }, uEye: { value: camera.position }, uZoomK: zoomK },
            side: THREE.DoubleSide,
            vertexShader: `attribute vec4 sun;
uniform vec3 uEye;
varying vec2 vUv;
varying float vKeep, vThin, vLeaf;
${PLANT_FADE_GLSL}
${THIN_GLSL}
void main() {
	vUv = uv;
	vThin = thinOf(sun.a);
	/* plants that have faded from view (see patchCutout) cast nothing */
	vKeep = (sun.a < 0.5) == ${plants} ? 1.0 : 0.0;
	vLeaf = step(abs(sun.a - ${LEAF_A.toFixed(4)}), 0.02);
	if (${plants && MSAA} && plantFades(sun.a)) vKeep *= step(0.5, plantFade((modelMatrix * vec4(position, 1.0)).xyz));
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
            fragmentShader: `uniform sampler2D map;
varying vec2 vUv;
varying float vKeep, vThin, vLeaf;
void main() {
	/* leaves cast as whole blocks, as the bake takes them: through their
	   texture's holes a sparse one (cherry) cast a scatter of dots */
	if (vKeep < 0.5 || vLeaf < 0.5 && texture2D(map, vUv).a < 0.5) discard;
	gl_FragColor = vec4(vThin, 0.0, 0.0, 1.0);
}`,
        });
    }
    function depthMat(m) {
        if (m.name === "WATER") return [null, null, waterDepthMat];
        if (m.name === "BLEND") {
            if (!depthMats.has(m)) depthMats.set(m, [null, null, null, glassDepth(m)]);
            return depthMats.get(m);
        }
        if (m.name !== "OPAQUE" && m.name !== "MASK") return [null, null, null];
        if (!depthMats.has(m)) depthMats.set(m, m.name === "OPAQUE"
            ? [solidDepth(), null, null]
            : [cutoutDepth(m, false), cutoutDepth(m, true), null]);
        return depthMats.get(m);
    }
    /* the water map: its surface, either side, but not a fall's upright faces:
     * all up one the light comes in at the same place of the ripples, which
     * drew it out into long streaks on the bed behind */
    const waterDepthMat = new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        vertexShader: "varying vec3 vAt;\nvoid main() { vAt = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: `varying vec3 vAt;
void main() {
	vec3 n = cross(dFdx(vAt), dFdy(vAt));
	if (n.y * n.y < 0.1 * dot(n, n)) discard;
	gl_FragColor = vec4(0.0);
}`,
    });

    Object.assign(app, { gradK, PLANT_FADE, RIPPLE, RIPPLE_LONG, RIPPLE_MOVE_PX, WAVE, WIND_LEAN, WAVE_FPS, depthMat, depthMats, linBlend, patchCutout, patchGlass, glassFilter, updateWaves,
                       LEAF_A, patchLight, patchWater, rippleU, waterMats, waterU, waveU, flameU, FLAMES });
}
