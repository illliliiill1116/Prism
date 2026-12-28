/*
 * The shader programs, compiled in the background while the map loads.
 *
 * The solids', cut-outs' and glass's take a second or two each (the live
 * shadows), and a program not ready when it is first drawn with holds the
 * whole page until it is: one after the other they froze it for five
 * seconds. Here all are asked for at the start, side by side, and nothing is
 * drawn before the sky's is there and the materials' plain ones, which light
 * by the bake alone (as ?shadow=0) and take a tenth of the time. Those serve
 * till the full ones are ready (app.fullLight), and on where graphics are too
 * slow for those (pace.js).
 */
import * as THREE from "three";

export function setupWarm(app) {
    const { LAMPS_ON, camera, composer, depthMat, glassFilter, lampMat, regionMaterials, renderer, scene, shadowOn, sky } = app;
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    /* kept: a program goes when nothing uses it, as when every region has gone out of sight */
    const kept = [];
    const meshOf = m => new THREE.Mesh(geometry, m);
    const setOf = full => regionMaterials(new THREE.Texture()).map(m => { m.userData.full = full; return meshOf(m); });
    /* compiles what these are drawn with, in a scene like into; done once the browser says so */
    function compile(meshes, into = scene) {
        const had = new Set(renderer.info.programs), group = new THREE.Group();
        if (meshes[0].parent) renderer.compile(meshes[0], camera, into);
        else { group.add(...meshes); kept.push(group); renderer.compile(group, camera, into); }
        const mine = renderer.info.programs.filter(p => !had.has(p));
        return new Promise(done => {
            const look = () => { if (app.dead) return; if (mine.every(p => p.isReady())) done(); else setTimeout(look, 10); };
            look();
        });
    }
    function warm() {
        /* as the frame's: a program is made for the target it draws to */
        renderer.setRenderTarget(app.fx ? app.sceneRT : null);
        const skyDone = compile([sky]), plain = setOf(false), plainDone = compile(plain);
        const fullDone = shadowOn ? compile(setOf(true)) : plainDone;
        const mats = plain.map(o => o.material);
        const casts = [...mats.flatMap(depthMat), ...(LAMPS_ON ? mats.map(lampMat) : [])].filter(Boolean);
        const inSceneDone = compile([glassFilter(mats[2]), ...app.warmInScene].map(meshOf));
        /* these are drawn in scenes of their own, without the fog: another program */
        const restDone = compile([...casts, ...app.warmMats].map(meshOf), new THREE.Scene());
        /* the last pass, to the page itself */
        renderer.setRenderTarget(null);
        const lastDone = app.fx ? compile([meshOf(composer.passes[composer.passes.length - 1].material)], new THREE.Scene()) : null;
        const plainAll = Promise.all([skyDone, plainDone, inSceneDone, restDone, lastDone]).then(go);
        Promise.all([plainAll, fullDone]).then(full);
    }
    function go() {
        app.canDraw = true;
        app.tryOut();
        app.requestDraw();
    }
    /* tried out again: there is some of the map to draw by now */
    function full() {
        app.fullReady = true;
        app.tryOut();
        app.setFullLight(app.live);
        app.lit = true;
        app.requestDraw();
    }
    /* where the browser cannot compile in the background, each program at its first use, as three does */
    if (renderer.extensions.has("KHR_parallel_shader_compile")) warm(); else { go(); full(); }
}
