/*
 * Photos (P): the view saved as a PNG, up to 4x the screen's size.
 */
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

export function setupPhoto(app) {
    const { DOF_MAX, applyCam, bloom, bloomView, camEl, camera, controls, dofPass, draw, fitZoomK, gradK, hint, renderer,
            shotBloom, shotFrame, shotGrab, sizeEffects, waterU, zoomK } = app;
    /* A photo k times the screen's size each way, drawn in tiles of the
     * screen's size through a view offset, each with a margin of SHOT_PAD that
     * is cut off, so what reaches over a tile's edge (blur, bloom, water's
     * screen-space reflections fading out at the edge) is drawn as in one
     * frame. First the detail a screen k times as sharp would load comes in
     * (up to SHOT_WAIT ms). In the tiles the shadow maps, the eye's shade and
     * the time stand still, the effects measured in pixels grow k times, the
     * vignette follows the whole picture (shotFrame), and the depth of field
     * takes the focus depth from the whole view, the water's reflections the
     * whole view's scene (shotGrab, drawn larger, up to GRAB_MAX_PX), the bloom
     * the whole view's (shotBloom). The tilt blur is left out (fitTilt).
     * Each tile is drawn SAMPLES times, moved by parts of a pixel, and averaged
     * in linear light: one draw smooths only the blocks' outlines, and texels,
     * plants, shadows and reflections were as jagged as on screen, at any size.
     * Fewer where that would take over SHOT_TIME ms. */
    const SHOT_PAD = 0.12, SHOT_WAIT = 20000, SHOT_MAX_PX = 200e6, SHOT_MAX_SIDE = 16384;
    const SAMPLES = 16, SHOT_TIME = 30000, GRAB_MAX_PX = 8.3e6;
    const scaleSel = camEl("cscale");
    scaleSel.addEventListener("change", () => scaleSel.blur());
    const frameNext = () => new Promise(r => setTimeout(r, 0));
    function save(cv, k) {
        if (app.onPhoto) { app.onPhoto(cv); return; }
        cv.toBlob(b => {
            const a = document.createElement("a"), d = new Date(), z = n => String(n).padStart(2, "0");
            a.href = URL.createObjectURL(b);
            a.download = `prism-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}${k > 1 ? `-${cv.width}x${cv.height}` : ""}.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            hint(`photo saved, ${cv.width}×${cv.height}`);
        }, "image/png");
    }
    /* the average of what is drawn on the canvas, in a half-float target */
    const RAW_VS = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
    function averager(w, h) {
        const tex = new THREE.FramebufferTexture(w, h), at = new THREE.Vector2();
        const sum = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
        const mat = (t, body, more) => new THREE.ShaderMaterial({ uniforms: { t: { value: t }, uW: { value: 1 } }, vertexShader: RAW_VS,
            fragmentShader: `uniform sampler2D t; uniform float uW; varying vec2 vUv; void main() { vec3 c = texture2D(t, vUv).rgb; gl_FragColor = vec4(${body}, 1.0); }`,
            depthTest: false, depthWrite: false, ...more });
        const add = mat(tex, "pow(c, vec3(2.2)) * uW", { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
        const show = mat(sum.texture, "pow(c, vec3(1.0 / 2.2))", { blending: THREE.NoBlending });
        const quad = new FullScreenQuad(null);
        const go = (m, target) => {
            const ac = renderer.autoClear;
            renderer.autoClear = false;
            quad.material = m; renderer.setRenderTarget(target); quad.render(renderer);
            renderer.setRenderTarget(null);
            renderer.autoClear = ac;
        };
        return {
            start() { renderer.setRenderTarget(sum); renderer.clear(); renderer.setRenderTarget(null); },
            add(weight) { renderer.setRenderTarget(null); renderer.copyFramebufferToTexture(at, tex); add.uniforms.uW.value = weight; go(add, sum); },
            show() { go(show, null); },
            free() { tex.dispose(); sum.dispose(); add.dispose(); show.dispose(); quad.dispose(); },
        };
    }
    /* spread evenly over the pixel however many are taken, -0.5..0.5 */
    const halton = (i, b) => { let f = 1, r = 0; for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; };
    let shooting = false;
    /* scale: the photo's size in screens a side, else the panel's */
    async function shoot(scale) {
        if (shooting) return;
        /* what slow frames took off (pace.js) is back for a photo, which can take its time */
        const held = renderer.getPixelRatio(), quads = app.quadBudget;
        if (held < app.PR_MIN) { renderer.setPixelRatio(app.PR_MIN); sizeEffects(); }
        const W = renderer.domElement.width, H = renderer.domElement.height;
        let k = Number(scale) || Number(scaleSel.value) || 1;
        while (k > 1 && (W * k * H * k > SHOT_MAX_PX || Math.max(W, H) * k > SHOT_MAX_SIDE)) k--;
        shooting = true;
        controls.enabled = false;
        const ratio = renderer.getPixelRatio();
        let avg = null;
        try {
            /* the detail for the larger picture */
            if (app.map && k > 1) {
                app.quadBudget = app.BUDGET_MAX;
                zoomK.value /= k;
                const t0 = performance.now();
                for (let n = 0; performance.now() - t0 < SHOT_WAIT; ) {
                    hint(`photo ${k}×: loading detail…`, 60000);
                    draw();
                    await new Promise(r => setTimeout(r, 100));
                    n = app.map.settled ? n + 1 : 0;
                    if (n >= 3) break;
                }
            }
            draw();
            if (bloom.enabled && app.fx) { shotBloom.keep(renderer); bloom.enabled = false; bloomView.enabled = true; }
            /* the focus depth, from the whole view's blur radii target (g: depth) */
            const dofU = dofPass.zMat.uniforms, blurU = dofPass.blur.uniforms;
            if (dofPass.enabled) {
                const px = new Uint16Array(4), z = dofPass.z, f = dofU.uFocusUv.value;
                renderer.readRenderTargetPixels(z, Math.min(z.width - 1, Math.floor(f.x * z.width)), Math.min(z.height - 1, Math.floor(f.y * z.height)), 1, 1, px);
                dofU.uFocusZ.value = THREE.DataUtils.fromHalfFloat(px[1]);
            }
            /* what the water mirrors, at the photo's size or near it */
            const g = Math.max(1, Math.min(k, Math.sqrt(GRAB_MAX_PX / (W * H))));
            const resize = r => { renderer.setPixelRatio(r); sizeEffects(); };
            shotGrab.want = true;
            if (g > 1) resize(ratio * g);
            draw();
            shotGrab.want = false;
            if (g > 1) resize(ratio);
            waterU.uFullOn.value = 1;
            dofU.uK.value *= k; dofU.uMaxR.value = blurU.uMaxR.value = DOF_MAX * k; blurU.uTaps.value = 10 * k;
            const FW = W * k, FH = H * k, pad = k > 1 ? SHOT_PAD : 0, px = Math.round(W * pad), py = Math.round(H * pad);
            const cw = W - 2 * px, ch = H - 2 * py, nx = Math.ceil(FW / cw), ny = Math.ceil(FH / ch);
            const out = document.createElement("canvas");
            out.width = FW; out.height = FH;
            const ctx = out.getContext("2d");
            app.shot = { k, time: performance.now() };
            avg = averager(W, H);
            let ns = SAMPLES;
            for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
                hint(`photo ${k}×: tile ${j * nx + i + 1} of ${nx * ny}`, 60000);
                await frameNext();
                const x = i * cw, y = j * ch;
                shotFrame.value.set((x - px) / FW, 1 - (y - py + H) / FH, 1 / k, 1 / k);
                const t0 = performance.now(), n = ns;
                gradK.value = n >= 4 ? 0.5 : 1;
                avg.start();
                for (let s = 0; s < n; s++) {
                    camera.setViewOffset(FW, FH, x - px + halton(s + 1, 2) - 0.5, y - py + halton(s + 1, 3) - 0.5, W, H);
                    draw();
                    avg.add(1 / n);
                }
                avg.show();
                ctx.drawImage(renderer.domElement, px, py, Math.min(cw, FW - x), Math.min(ch, FH - y), x, y, Math.min(cw, FW - x), Math.min(ch, FH - y));
                /* reading a pixel waits for the GPU, so the time is all of it */
                if (i + j === 0) {
                    ctx.getImageData(0, 0, 1, 1);
                    ns = THREE.MathUtils.clamp(Math.floor(n * SHOT_TIME / ((performance.now() - t0) * nx * ny)), 1, SAMPLES);
                }
            }
            hint(`photo ${k}×: saving ${FW}×${FH}…`, 60000);
            await frameNext();
            save(out, k);
        } catch (e) {
            console.warn(e);
            hint(`photo failed: ${e.message || e}`);
        } finally {
            app.shot = null;
            gradK.value = 1;
            if (avg) avg.free();
            app.quadBudget = quads;
            if (renderer.getPixelRatio() !== held) { renderer.setPixelRatio(held); sizeEffects(); }
            shotGrab.want = false;
            waterU.uFullOn.value = 0;
            shotGrab.free();
            if (bloomView.enabled) { bloomView.enabled = false; bloom.enabled = true; shotBloom.free(); }
            camera.clearViewOffset();
            shotFrame.value.set(0, 0, 1, 1);
            dofPass.zMat.uniforms.uFocusZ.value = 0;
            dofPass.zMat.uniforms.uMaxR.value = dofPass.blur.uniforms.uMaxR.value = DOF_MAX;
            dofPass.blur.uniforms.uTaps.value = 10;
            fitZoomK();
            applyCam();
            controls.enabled = true;
            shooting = false;
            draw();
        }
    }

    Object.assign(app, { shoot });
}
