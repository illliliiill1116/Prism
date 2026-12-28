/*
 * Drawing a frame: at most one per display frame, and the view handed to
 * onView. How much is drawn follows how fast frames come: pace.js.
 */
import * as THREE from "three";

export function setupFrame(app) {
    const { RIPPLE, WAVE, WAVE_FPS, camera, composer, controls, fitTilt, linBlend, rayU,
            renderShadow, renderer, rippleU, scene, updateWaves, shadowBox, shadowMeshes, sizeEffects, sky, stats, tiltH, tiltV,
            waterMats, waveU } = app;
    /* one frame finished on the GPU (?diag&bench, the test hooks), in ms; fresh = with a new shadow map */
    function timeFrame(fresh) {
        if (fresh) shadowBox.H = 0;
        const gl = renderer.getContext(), t = performance.now();
        draw();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        return performance.now() - t;
    }

    /* at most one draw per display frame, however many events ask for it */
    let drawQueued = false;
    let drawAsked = 0;
    function requestDraw() {
        if (drawQueued || app.shot || app.dead) return;
        drawQueued = true;
        drawAsked = performance.now();
        requestAnimationFrame(() => { drawQueued = false; if (app.shot) return; app.adapt(performance.now(), drawAsked); draw(); });
    }
    const eyeLocal = [0, 0, 0];
    function faceCullAll(dir) {
        for (const [o] of shadowMeshes) {
            if (!o.userData.face || !o.visible) continue;
            if (!dir) {
                const g = o.parent.position, s = 1 / o.parent.scale.x;
                eyeLocal[0] = (camera.position.x - g.x) * s; eyeLocal[1] = (camera.position.y - g.y) * s; eyeLocal[2] = (camera.position.z - g.z) * s;
            }
            app.faceCull(o, eyeLocal, dir && o.material.name === "OPAQUE" ? dir : null);
        }
    }
    let waveTimer = 0;
    /* The view (cam, at, sun, fly and the camera panel's settings) as
     * parameters: handed to onView a little after it stops changing (the
     * page keeps it in its address, so a reload comes back to it). */
    let viewTimer = 0, viewSaved = "";
    const r = v => v.toArray().map(x => Math.round(x * 10) / 10).join(",");
    function view() {
        const p = new URLSearchParams();
        p.set("cam", r(camera.position));
        p.set("at", r(controls.target));
        p.set("sun", String(Math.round(app.sunDeg * 10) / 10));
        if (app.flying) p.set("fly", "1");
        if (app.walking) p.set("walk", "1");
        app.camParams(p);
        return p;
    }
    function saveView() {
        viewTimer = 0;
        const key = [r(camera.position), r(controls.target), app.sunDeg.toFixed(1), app.flying, app.walking, app.camKey()].join(";");
        if (key === viewSaved || app.dead) return;
        viewSaved = key;
        if (app.onView) app.onView(view());
    }
    function draw() {
        if (app.dead) return;
        if (!app.canDraw) { if (app.map) app.updateTiles(); return; } /* see warm.js */
        stats.draws++;
        if (!viewTimer) viewTimer = setTimeout(saveView, 500);
        waveU.uTime.value = (app.shot ? app.shot.time : performance.now()) / 1000;
        rippleU.uPixK.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / renderer.domElement.height / (app.shot ? app.shot.k : 1);
        sky.material.uniforms.uTime.value = waveU.uTime.value;
        sky.material.uniforms.uShotK.value = app.shot ? app.shot.k : 1;
        updateWaves(waveU.uTime.value);
        if (app.map) app.updateTiles();
        const animated = app.updateAnim();
        if (!app.shot) app.drawLamps();
        if (!app.shot) renderShadow(); /* its fit follows the frustum: a photo's tiles keep the whole view's */
        faceCullAll(null);
        if (app.fx) fitTilt();
        for (const m of waterMats) m.blendDstAlpha = app.fx ? THREE.ZeroFactor : THREE.OneFactor;
        linBlend.value = app.fx ? 1 : 0;
        rayU.uRayHere.value = app.fx ? 0 : 1;
        if (app.fx) composer.render(); else renderer.render(scene, camera);
        /* plants, rippling water or fire in view: the wind keeps them moving; or the eye's shade still
           easing (see renderEyeShade), which needs no more frames than they do */
        if ((animated || (app.map ? app.map.moving : WAVE > 0 || RIPPLE > 0) || performance.now() < app.eyeSettle) && !waveTimer && !document.hidden && app.visible)
            waveTimer = setTimeout(() => { waveTimer = 0; requestDraw(); }, 1000 / WAVE_FPS);
    }
    app.on(document, "visibilitychange", () => { if (!document.hidden) requestDraw(); });

    Object.assign(app, { draw, requestDraw, timeFrame, view });
}
