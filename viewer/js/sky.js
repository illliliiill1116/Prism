/*
 * The sky dome: the atmosphere's colour, the sun's disc, moon and stars.
 *
 * Sky: a dome lit by single scattering in a model atmosphere (Rayleigh
 * air, Mie haze), the sun in it; fog and water take their colours from it
 * (?exposure= its brightness). At night a procedural star field with the
 * real sky's brightness and colour spread, twinkling, dimmed and reddened
 * near the horizon, the Milky Way and the air's faint blue glow; it turns with the moon (?stars=
 * brightness, 0 = none). Distance haze plus ground mist low down
 * (?mist=, 0 = none), both greying colour before it fades to the horizon.
 */
import * as THREE from "three";

export function setupSky(app) {
    const { HAZE_AZ, HAZE_EL, NIGHT_HORIZON, NIGHT_REFL_HIGH, NIGHT_REFL_LOW, NIGHT_ZENITH, RAYS, RAY_FAR, RAY_GLSL, SKY_SUN, SUN_COL,
            SUN_TILT, q, rayU, scene, skyU } = app;
    /* The sky's colour by single scattering (Nishita): along the view ray,
     * sunlight that reached each point through the air, scattered towards the
     * eye by air molecules (Rayleigh: blue, broad) and haze (Mie: white, bunched
     * around the sun), both thinned on the way. Low suns light through more
     * air, so sunsets redden by themselves and the sky darkens after them.
     * Worked out on the CPU into a LUT whenever the sun moves - the sky is
     * symmetric about the sun's vertical plane, so by the angle from the sun's
     * bearing (0..180) and elevation (0..90, sqrt-spaced: detail at the horizon)
     * - and tone mapped there (1 - e^-x), so what the fog and water take from
     * it is exactly what the dome shows. */
    const ATM = { R: 6360e3, RA: 6420e3, HR: 8e3, HM: 1.2e3, EYE: 600,
                  BR: [5.8e-6, 13.5e-6, 33.1e-6], BM: 21e-6, G: 0.76, SUN: 20,
                  /* ozone: absorbs, scatters nothing, in a layer around 25 km; it
                     takes the yellow-green out of long low paths (no olive horizon) */
                  BO: [0.65e-6, 1.881e-6, 0.085e-6], OH: 25e3, OW: 15e3 };
    const ozone = h => Math.max(0, 1 - Math.abs(h - ATM.OH) / ATM.OW);
    /* extinction of channel c over air (Rayleigh, Mie, ozone) */
    const ext = (c, r, m, o) => ATM.BR[c] * r + ATM.BM * 1.1 * m + ATM.BO[c] * o;
    const EXPOSURE = 1.6, DUSK = [1.25, 0.62, 0.70];
    const SKY_W = 48, SKY_H = 32;
    const skyData = new Uint16Array(SKY_W * SKY_H * 4);
    const skyLut = new THREE.DataTexture(skyData, SKY_W, SKY_H, THREE.RGBAFormat, THREE.HalfFloatType);
    skyLut.magFilter = skyLut.minFilter = THREE.LinearFilter;
    skyLut.wrapS = skyLut.wrapT = THREE.ClampToEdgeWrapping;
    /* how far along (ox, oy, oz) + t (dx, dy, dz) the ray leaves the sphere of radius r; < 0 if it misses */
    function sphereExit(ox, oy, oz, dx, dy, dz, r) {
        const b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - r * r, h = b * b - c;
        return h < 0 ? -1 : -b + Math.sqrt(h);
    }
    /* air (Rayleigh, Mie, ozone) between a point and the sun, or null in the earth's shadow */
    const odL = [0, 0, 0];
    function sunDepth(px, py, pz, sx, sy, sz) {
        const b = px * sx + py * sy + pz * sz, c = px * px + py * py + pz * pz - ATM.R * ATM.R;
        if (b < 0 && b * b - c > 0) return null;
        const t = sphereExit(px, py, pz, sx, sy, sz, ATM.RA), n = 6, ds = t / n;
        odL[0] = odL[1] = odL[2] = 0;
        for (let i = 0; i < n; i++) {
            const u = (i + 0.5) * ds, x = px + sx * u, y = py + sy * u, z = pz + sz * u;
            const h = Math.sqrt(x * x + y * y + z * z) - ATM.R;
            odL[0] += Math.exp(-h / ATM.HR) * ds; odL[1] += Math.exp(-h / ATM.HM) * ds; odL[2] += ozone(h) * ds;
        }
        return odL;
    }
    /* the light scattered to the eye from direction d, sun s (unit vectors), before
     * tone mapping. Steps grow with distance (t ~ i^2): along the horizon blue is
     * used up within a few tens of km, and a first step that long would dim its
     * own light as though it were all at the far end - an olive horizon. */
    function scatter(dx, dy, dz, sx, sy, sz, out) {
        const oy = ATM.R + ATM.EYE, n = 16;
        const t = sphereExit(0, oy, 0, dx, dy, dz, ATM.RA);
        let odR = 0, odM = 0, odO = 0;
        const sr = [0, 0, 0], sm = [0, 0, 0];
        for (let i = 0; i < n; i++) {
            const t0 = t * (i / n) ** 2, t1 = t * ((i + 1) / n) ** 2, ds = t1 - t0, u = (t0 + t1) / 2;
            const x = dx * u, y = oy + dy * u, z = dz * u;
            const h = Math.sqrt(x * x + y * y + z * z) - ATM.R;
            const hr = Math.exp(-h / ATM.HR) * ds, hm = Math.exp(-h / ATM.HM) * ds, ho = ozone(h) * ds;
            /* the air up to the middle of this step */
            const l = sunDepth(x, y, z, sx, sy, sz);
            if (l)
                for (let c = 0; c < 3; c++) {
                    const a = Math.exp(-ext(c, odR + hr / 2 + l[0], odM + hm / 2 + l[1], odO + ho / 2 + l[2]));
                    sr[c] += a * hr; sm[c] += a * hm;
                }
            odR += hr; odM += hm; odO += ho;
        }
        const mu = dx * sx + dy * sy + dz * sz, g = ATM.G;
        const pr = 3 / (16 * Math.PI) * (1 + mu * mu);
        const pm = 3 / (8 * Math.PI) * (1 - g * g) * (1 + mu * mu) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
        for (let c = 0; c < 3; c++) out[c] = ATM.SUN * (sr[c] * ATM.BR[c] * pr + sm[c] * ATM.BM * pm);
        return out;
    }
    /* the sun's light after the air between it and the eye */
    function sunThrough(sx, sy, sz, out) {
        const l = sunDepth(0, ATM.R + ATM.EYE, 0, sx, sy, sz);
        for (let c = 0; c < 3; c++) out[c] = l ? Math.exp(-ext(c, l[0], l[1], l[2])) : 0;
        return out;
    }
    const tone = x => 1 - Math.exp(-EXPOSURE * x);
    /* the LUT's elevation for row j, and the row for an elevation (as the shader's) */
    const lutEl = j => (j / (SKY_H - 1)) ** 2 * Math.PI / 2;
    const lutAvg = (el, out) => { /* the ring at elevation el, averaged around: fog and water */
        const j = Math.sqrt(el / (Math.PI / 2)) * (SKY_H - 1), j0 = Math.floor(j), j1 = Math.min(j0 + 1, SKY_H - 1), f = j - j0;
        out[0] = out[1] = out[2] = 0;
        for (let i = 0; i < SKY_W; i++)
            for (let c = 0; c < 3; c++) {
                const w = (i == 0 || i == SKY_W - 1) ? 0.5 : 1;
                out[c] += w * (skyRaw[(j0 * SKY_W + i) * 3 + c] * (1 - f) + skyRaw[(j1 * SKY_W + i) * 3 + c] * f) / (SKY_W - 1);
            }
        return out;
    };
    const skyRaw = new Float32Array(SKY_W * SKY_H * 3);
    const atmTmp = [0, 0, 0], atmT2 = [0, 0, 0];
    let atmKey = null;
    function atmosphere(n) {
        /* in the LUT's frame: the sun's bearing along +x */
        const se = Math.asin(THREE.MathUtils.clamp(SKY_SUN.y, -1, 1)), sx = Math.cos(se), sy = Math.sin(se);
        const key = se.toFixed(5) + "/" + n.toFixed(4);
        if (key == atmKey) return;
        atmKey = key;
        /* Single scattering leaves a sunset's horizon a pale olive yellow,
           where dust and the light scattered again make it orange to rose:
           DUSK, over the horizon while the sun is low, most on its side. */
        const low = 1 - THREE.MathUtils.smoothstep(Math.abs(se), 0.04, 0.4);
        for (let j = 0; j < SKY_H; j++) {
            /* levelled off towards the horizon at the haze's own height over it:
               the last degree reddens so fast that after sunset it stood as a
               hard dark band, seen from a height, over the land in the haze */
            const el = Math.hypot(lutEl(j), 0.025), ce = Math.cos(el), dy = Math.sin(el);
            for (let i = 0; i < SKY_W; i++) {
                const az = i / (SKY_W - 1) * Math.PI;
                scatter(ce * Math.cos(az), dy, ce * Math.sin(az), sx, sy, 0, atmTmp);
                const k = low * (1 - THREE.MathUtils.smoothstep(el, 0, 0.6)) * (0.35 + 0.65 * (0.5 + 0.5 * Math.cos(az)) ** 2);
                for (let c = 0; c < 3; c++) {
                    const v = tone(atmTmp[c] * (1 + (DUSK[c] - 1) * k));
                    skyRaw[(j * SKY_W + i) * 3 + c] = v;
                    skyData[(j * SKY_W + i) * 4 + c] = THREE.DataUtils.toHalfFloat(v);
                }
                skyData[(j * SKY_W + i) * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
            }
        }
        skyLut.needsUpdate = true;
        /* the haze by the angle off the sun: the LUT's row just over the horizon */
        const jh = Math.round(Math.sqrt(0.02 / (Math.PI / 2)) * (SKY_H - 1)), nh = NIGHT_HORIZON.clone().convertSRGBToLinear().multiplyScalar(n);
        HAZE_AZ.forEach((a, k) => {
            const i = (jh * SKY_W + Math.round(a / 180 * (SKY_W - 1))) * 3;
            rayU.uHaze.value[k].setRGB(skyRaw[i], skyRaw[i + 1], skyRaw[i + 2]).add(nh);
        });
        /* and higher up, for what stands above it, as the dome shows it */
        const nz = NIGHT_ZENITH.clone().convertSRGBToLinear().multiplyScalar(n), night = new THREE.Color();
        HAZE_EL.forEach((el, r) => {
            const j = Math.sqrt(el / (Math.PI / 2)) * (SKY_H - 1), j0 = Math.floor(j), f = j - j0;
            night.copy(nh).lerp(nz, THREE.MathUtils.smoothstep(Math.sin(el), 0, 0.55));
            HAZE_AZ.forEach((a, k) => {
                const i = Math.round(a / 180 * (SKY_W - 1));
                const at = c => skyRaw[(j0 * SKY_W + i) * 3 + c] * (1 - f) + skyRaw[((j0 + 1) * SKY_W + i) * 3 + c] * f;
                rayU.uHazeUp.value[r * HAZE_AZ.length + k].setRGB(at(0), at(1), at(2)).add(night);
            });
        });
        rayU.uRaySunH.value.set(SKY_SUN.x, SKY_SUN.z);
        /* what the dome is mixed towards below the horizon, the fog, and the water's reflection */
        const add = (src, night, out) => out.setRGB(src[0], src[1], src[2]).add(night.clone().convertSRGBToLinear().multiplyScalar(n));
        add(lutAvg(0.02, atmT2), NIGHT_HORIZON, skyU.uHorizon.value);
        add(lutAvg(Math.PI / 2, atmT2), NIGHT_ZENITH, skyU.uZenith.value);
        add(lutAvg(0.6, atmT2), NIGHT_REFL_HIGH, skyU.uReflHigh.value);
        add(lutAvg(0.08, atmT2), NIGHT_REFL_LOW, skyU.uReflLow.value);
        if (scene.fog) scene.fog.color.copy(skyU.uHorizon.value);
        /* the disc: white sunlight through the air */
        sunThrough(SKY_SUN.x, SKY_SUN.y, SKY_SUN.z, atmT2);
        const m = Math.max(atmT2[0], atmT2[1], atmT2[2], 1e-6);
        SUN_COL.setRGB(atmT2[0] / m, atmT2[1] / m, atmT2[2] / m).multiplyScalar(Math.min(1, m * 4));
    }
    /* The night sky turns with the sun and moon: about the axis square to their
     * arc (sunAt's plane), by the sun's angle, so stars rise in the east. */
    const STAR_AXIS = new THREE.Vector3(0, Math.sin(SUN_TILT), Math.cos(SUN_TILT));
    const starRot = new THREE.Matrix3(), starRot4 = new THREE.Matrix4();
    const STARS = q.has("stars") ? Number(q.get("stars")) : 1;
    /* The Milky Way placed as it should look at midnight (sun at 270): arching
     * high across the sky, its bright centre some 25 degrees up; turned back by
     * that hour into the sky's own frame. */
    const GAL = (() => {
        const pole = new THREE.Vector3(0.6, 0.15, 0.78).normalize(), up = new THREE.Vector3(0, 1, 0);
        const across = new THREE.Vector3().crossVectors(pole, up).normalize();
        const rise = up.clone().addScaledVector(pole, -pole.dot(up)).normalize();
        const centre = across.multiplyScalar(Math.cos(0.44)).addScaledVector(rise, Math.sin(0.44));
        const back = new THREE.Matrix4().makeRotationAxis(STAR_AXIS, -1.5 * Math.PI);
        return { pole: pole.applyMatrix4(back), centre: centre.applyMatrix4(back) };
    })();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
        uniforms: { uZenith: skyU.uZenith, uHorizon: skyU.uHorizon, uNight: skyU.uNight, uSun: { value: SKY_SUN }, uSunCol: { value: SUN_COL },
                    uLut: { value: skyLut }, uNightZ: { value: NIGHT_ZENITH.clone().convertSRGBToLinear() }, uNightH: { value: NIGHT_HORIZON.clone().convertSRGBToLinear() },
                    uStarRot: { value: starRot }, uTime: { value: 0 }, uShotK: { value: 1 }, uGalPole: { value: GAL.pole }, uGalCentre: { value: GAL.centre }, ...rayU },
        vertexShader: `varying vec3 vDir;
void main() {
	vDir = position;
	gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
	gl_Position.z = gl_Position.w;
}`,
        fragmentShader: `varying vec3 vDir;
uniform vec3 uZenith, uHorizon, uSun, uSunCol, uNightZ, uNightH;
uniform float uNight, uTime, uShotK;
uniform sampler2D uLut;
uniform mat3 uStarRot;
uniform vec3 uGalPole, uGalCentre;
${RAYS > 0 ? RAY_GLSL : ""}

/* ---- the night sky, procedural but by the real sky's numbers ---- */
uvec3 pcg3(uvec3 v) {
	v = v * 1664525u + 1013904223u;
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	v ^= v >> 16u;
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	return v;
}
vec3 rnd3(ivec3 p) { return vec3(pcg3(uvec3(p))) * (1.0 / 4294967295.0); }
float vhash(vec3 p) { p = fract(p * 0.3183099 + 0.1) * 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 p) {
	vec3 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(mix(vhash(i), vhash(i + vec3(1, 0, 0)), f.x), mix(vhash(i + vec3(0, 1, 0)), vhash(i + vec3(1, 1, 0)), f.x), f.y),
	           mix(mix(vhash(i + vec3(0, 0, 1)), vhash(i + vec3(1, 0, 1)), f.x), mix(vhash(i + vec3(0, 1, 1)), vhash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
	float v = 0.0, a = 0.5;
	for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.03 + 3.1; a *= 0.5; }
	return v;
}
/* cube-face cells, tan-warped so each covers about the same patch of sky */
const float STAR_N = 120.0;
vec3 faceDir(int f, vec2 w) {
	vec2 uv = tan(w * 0.7853982);
	return f == 0 ? vec3(1.0, uv) : f == 1 ? vec3(-1.0, uv) : f == 2 ? vec3(uv.x, 1.0, uv.y) :
	       f == 3 ? vec3(uv.x, -1.0, uv.y) : f == 4 ? vec3(uv, 1.0) : vec3(uv, -1.0);
}
/* One star per cell, at a random place in it. Brightness: a sky has about
 * three times as many stars per magnitude fainter, so flux ~ r^-0.8 of a
 * uniform r - most are barely there, a few hundred stand out. Colour from the
 * real spread of star temperatures (most yellow-white), seen only in the
 * brighter ones (the eye sees faint light without colour). A faint star is a
 * point, no larger than a pixel; what tells a bright one is more its size and
 * the halo round it than its white, which every one over 1 has.
 * share: the part of the cells that have one; gain: what dims them. */
vec3 starLayer(vec3 c, float px, float N, int seed, float f0, float cap, float share, float gain) {
	vec3 a = abs(c);
	int f; vec2 uv;
	if (a.x >= a.y && a.x >= a.z) { f = c.x > 0.0 ? 0 : 1; uv = c.yz / a.x; }
	else if (a.y >= a.z) { f = c.y > 0.0 ? 2 : 3; uv = c.xz / a.y; }
	else { f = c.z > 0.0 ? 4 : 5; uv = c.xy / a.z; }
	vec2 g = (atan(uv) * 1.2732395 * 0.5 + 0.5) * N, cell = floor(g);
	float lowk = 1.0 - smoothstep(0.0, 0.6, (c * uStarRot).y);
	float sg = px * uShotK * 0.42; /* in a large photo as on screen, not a quarter of the light */
	vec3 sum = vec3(0.0);
	for (int j = -1; j <= 1; j++)
		for (int i = -1; i <= 1; i++) {
			vec2 k = cell + vec2(i, j);
			if (k.x < 0.0 || k.y < 0.0 || k.x >= N || k.y >= N) continue;
			vec3 r2 = rnd3(ivec3(int(k.y) + 5003, int(k.x), f + seed));
			if (r2.y > share) continue;
			vec3 r = rnd3(ivec3(int(k.x), int(k.y), f * 977 + seed));
			vec3 sd = normalize(faceDir(f, (k + 0.05 + 0.9 * r.xy) / N * 2.0 - 1.0));
			vec3 dv = c - sd;
			float t2 = dot(dv, dv);
			float flux = min(f0 * (pow(max(r.z, 1e-6), -0.8) - 1.0), cap) * gain;
			/* twinkling: the air's slow shimmer, more low down where the light crosses more of it */
			flux *= 1.0 + (0.05 + 0.25 * lowk) * sin(uTime * (1.1 + 1.4 * r2.y) + r2.z * 60.0) * sin(uTime * (0.6 + 0.8 * r2.z) + r2.y * 31.0);
			float big = log2(1.0 + flux), sz = sg * (1.0 + 0.35 * big);
			float core = min(flux, 1.5) * exp(-t2 / (2.0 * sz * sz));
			float halo = 0.05 * max(flux - 0.25, 0.0) / (1.0 + t2 / (6.0 * sg * sg)) * smoothstep(0.9 / N, 0.0, sqrt(t2));
			float T = r2.x;
			vec3 tint = T < 0.18 ? vec3(0.58, 0.74, 1.00) : T < 0.45 ? vec3(0.86, 0.92, 1.00) : T < 0.75 ? vec3(1.00, 0.92, 0.76) :
			            T < 0.93 ? vec3(1.00, 0.76, 0.50) : vec3(1.00, 0.58, 0.36);
			tint = mix(vec3(0.92, 0.95, 1.0), tint, smoothstep(0.01, 0.25, flux));
			sum += tint * core + tint * tint * halo;
		}
	return sum;
}
/* The Milky Way: the disc of our galaxy seen from inside, a band round a
 * great circle, wider and brighter towards its centre. It is a soft glow, of
 * stars too faint to tell apart: drawn as a crowd of points it was television
 * snow. Star clouds and the dust before them give it its shape: the noise is
 * bent by noise, which makes wisps of its round blobs, and dust takes blue
 * light before red, so the lanes have brown edges. Only a few more faint
 * stars than elsewhere lie over it. In the sky's own frame, so it turns with
 * the stars. */
const float GALAXY = 0.11; /* as faint as the eye sees it: at 1, a long exposure's, it took over the sky */
vec3 milkyWay(vec3 c, float px, out float dust) {
	float b = dot(c, uGalPole);
	float core = pow(0.5 + 0.5 * dot(c, uGalCentre), 4.0);
	dust = 1.0;
	float w = 0.13 + 0.13 * core;
	if (abs(b) > 2.6 * w) return vec3(0.0);
	vec3 bend = vec3(vnoise(c * 4.0), vnoise(c * 4.0 + 17.0), vnoise(c * 4.0 + 41.0)) - 0.5;
	vec3 p = c + 0.16 * bend;
	b += 0.05 * bend.x;
	float wide = exp(-b * b / (w * w)), thin = exp(-b * b / (0.16 * w * w));
	float clouds = smoothstep(0.20, 0.80, fbm(p * 7.0));
	/* dust: a rift along the middle and finer wisps off it, never quite black */
	float f1 = fbm(p * 8.0 + 5.0), f2 = fbm(p * 26.0 + 23.0), f3 = fbm(p * 60.0 + 7.0);
	float lane = (b - 0.012 + 0.13 * (f1 - 0.5) + 0.05 * (f2 - 0.5)) / (0.016 + 0.018 * core);
	float tau = 1.5 * exp(-lane * lane) * smoothstep(0.25, 0.60, f2 + 0.08)
	          + 1.3 * exp(-b * b / (0.4 * w * w)) * smoothstep(0.48, 0.70, 0.6 * f2 + 0.4 * f1) * smoothstep(0.30, 0.60, f3);
	vec3 through = exp(-tau * vec3(0.85, 1.0, 1.15));
	dust = through.g;
	vec3 far = mix(vec3(0.55, 0.70, 1.0), vec3(1.0, 0.88, 0.76), smoothstep(0.25, 0.95, core));
	float light = (0.012 + 0.030 * core) * wide * (0.6 + 0.6 * clouds) + (0.010 + 0.035 * core) * thin * (0.6 + 0.6 * clouds);
	vec3 glow = far * light * through * (0.6 + 0.8 * f3);
	/* here and there a cloud of glowing hydrogen */
	glow += vec3(1.0, 0.30, 0.42) * 0.02 * thin * smoothstep(0.66, 0.80, fbm(c * 13.0 + 61.0)) * dust;
	dust = mix(1.0, dust, 0.4);
	return GALAXY * glow + starLayer(c, px, 340.0, 7919, 0.0040, 0.4, 0.35 * wide * (0.35 + 0.65 * clouds), dust);
}

void main() {
	vec3 d = normalize(vDir);
	/* the LUT by the angle from the sun's bearing and the elevation */
	float az = abs(atan(d.z, d.x) - atan(uSun.z, uSun.x));
	az = min(az, 6.2831853 - az) / 3.1415927;
	float el = sqrt(clamp(asin(clamp(d.y, -1.0, 1.0)) / 1.5707963, 0.0, 1.0));
	vec2 uv = (vec2(az, el) * vec2(${SKY_W - 1}.0, ${SKY_H - 1}.0) + 0.5) / vec2(${SKY_W}.0, ${SKY_H}.0);
	vec3 col = texture2D(uLut, uv).rgb + uNight * mix(uNightH, uNightZ, smoothstep(0.0, 0.55, d.y));
	/* looking down past the map's edge: a deeper haze, not one flat colour */
	col = mix(col, mix(uHorizon, uZenith, 0.45), smoothstep(0.0, -0.9, d.y));
	float s = max(dot(d, uSun), 0.0);
	col += uSunCol * pow(s, 120.0) * 0.5;
	/* the glow stops at white: what bloom spreads is the disc's light, not a
	   patch of sky tens of degrees wide that is past white already */
	col = min(col, vec3(1.0));
	/* no disc once the sun's light is gone (under the horizon, seen from a height: it drew black) */
	col = mix(col, uSunCol * 6.0, smoothstep(0.9993, 0.9996, s) * min(1.0, 8.0 * max(uSunCol.r, max(uSunCol.g, uSunCol.b))));
	/* at night the moon, opposite the sun, and stars */
	float m = max(-dot(d, uSun), 0.0);
	col += uNight * (vec3(0.30, 0.34, 0.45) * pow(m, 60.0) * 0.06 + vec3(0.75, 0.80, 0.95) * smoothstep(0.99955, 0.9998, m));
	/* the air's own faint glow, blue above and paler towards the horizon where
	   there is more of it; on below that, or it ended there in a line */
	col += uNight * (vec3(0.0016, 0.0030, 0.0075) + vec3(0.0035, 0.0060, 0.0095) * exp(-6.0 * abs(d.y))) * smoothstep(-0.7, 0.0, d.y);
	if (${STARS > 0} && uNight > 0.0 && d.y > -0.02) {
		vec3 c = uStarRot * d;
		float px = max(length(dFdx(d)), length(dFdy(d)));
		float dust;
		vec3 night = milkyWay(c, px, dust);
		night += starLayer(c, px, STAR_N, 13, 0.0045, 9.0, 1.0, 0.3 + 0.7 * dust);
		/* low down the light crosses more air: dimmer and redder (k per airmass, b > g > r) */
		float X = 1.0 / (max(d.y, 0.0) + 0.025);
		night *= exp(-vec3(0.10, 0.15, 0.27) * (X - 1.0)) * smoothstep(-0.02, 0.01, d.y);
		/* the moon's glow outshines what is near it */
		night *= 1.0 - 0.8 * pow(m, 30.0);
		col += uNight * ${STARS.toFixed(2)} * night;
	}
	${RAYS > 0 ? "if (uRayHere > 0.5) col += quadMean(lightShafts(cameraPosition, cameraPosition + d * " + RAY_FAR + ".0));" : ""}
	gl_FragColor = vec4(col, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
        side: THREE.BackSide, depthWrite: false, fog: false,
    }));
    sky.frustumCulled = false;
    sky.renderOrder = 1e9;
    scene.add(sky);

    Object.assign(app, { STAR_AXIS, atmosphere, sky, starRot, starRot4 });
}
