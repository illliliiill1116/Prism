/*
 * Keeping up: how much is drawn, by how fast this computer draws it.
 *
 * The live shadows take most of a frame: two thirds of it on graphics built
 * into the processor. Without them the bake's stay, so they are what goes
 * first. Whether to have them is settled before the map shows (tryOut): a
 * few frames of what there is by then, the sky and the effects, are timed.
 * After that how far apart the frames come is watched (adapt), and steps are
 * taken down while they are over SLOW ms, and back up while under FAST:
 *
 *   the pixel ratio to PR_MIN, the live shadows, the quads to BUDGET_SOFT,
 *   the pixel ratio to PR_LOW, the quads to BUDGET_MIN.
 *
 * ?shadow=1 keeps the live shadows whatever it takes, ?pr= the pixel ratio.
 */
export function setupPace(app) {
    const { BUDGET_MAX, BUDGET_MIN, PR_LOW, PR_MAX, PR_MIN, diag, q, renderer, shadowOn, sizeEffects, timeFrame } = app;
    const SLOW = 40, FAST = 22, FAR_OVER = 80;
    /* ms a frame lit by the bake alone, at a pixel ratio of 1: over PLAIN_MAX the live shadows would take it over
       SLOW (they make it 2 to 3 times as long), or over EMPTY_MAX with none of the map there yet; under PLAIN_FAST
       there is room to have them back */
    const PLAIN_MAX = 20, EMPTY_MAX = 12, PLAIN_FAST = 8;
    const BUDGET_SOFT = Math.min(2e6, BUDGET_MAX);
    const KEEP = q.get("shadow") === "1";
    const say = (what, med) => diag(`${what} (frames ${med.toFixed(0)} ms apart)`);

    function setLive(on) {
        if (app.live === on) return;
        app.live = on;
        app.setFullLight(on && app.fullReady);
        if (!on) { app.freeShadows(); app.freeLamps(); }
    }
    function setRatio(r) { renderer.setPixelRatio(r); sizeEffects(); }
    /* the first of them has things to set up; the others' least is the graphics' own time */
    function timed() {
        timeFrame(false);
        return Math.min(timeFrame(false), timeFrame(false), timeFrame(false));
    }
    /* as it would be at a pixel ratio of 1, near enough: that goes down before the live shadows do */
    const at1 = ms => ms / Math.max(1, renderer.getPixelRatio() ** 2);
    function tryOut() {
        if (!app.live || KEEP) return;
        let ms = timed();
        if (ms > SLOW && renderer.getPixelRatio() > PR_MIN) { setRatio(PR_MIN); ms = timed(); }
        if (at1(ms) > (app.map && app.map.shownQuads ? PLAIN_MAX : EMPTY_MAX)) {
            setLive(false);
            app.quadBudget = BUDGET_SOFT; /* less to fetch, too; more once it proves fast enough */
        }
        diag(`tried out: ${ms.toFixed(1)} ms a frame, live shadows ${app.live ? "on" : "off"}`);
    }

    /* the quads down from what is shown, by as much as the frames are over 30 ms */
    function fewer(med, least) {
        const b = app.quadBudget;
        app.quadBudget = Math.min(b, Math.max(least, Math.min(b, app.map.shownQuads) * Math.min(Math.max(30 / med, 0.3), 0.75)));
        say(`quad budget ${(b / 1e6).toFixed(2)} -> ${(app.quadBudget / 1e6).toFixed(2)} M`, med);
    }
    function down(med) {
        const pr = renderer.getPixelRatio(), shown = app.map ? Math.min(app.quadBudget, app.map.shownQuads) : 0;
        if (pr > PR_MIN) {
            setRatio(med > FAR_OVER ? PR_MIN : Math.max(PR_MIN, pr - 0.25));
            say(`pixel ratio ${pr} -> ${renderer.getPixelRatio()}`, med);
        } else if (app.live && !KEEP) {
            setLive(false);
            again = performance.now() + (wait *= 2);
            say("live shadows off", med);
        } else if (shown > BUDGET_SOFT) fewer(med, BUDGET_SOFT);
        else if (pr > PR_LOW) {
            setRatio(PR_LOW);
            say(`pixel ratio ${pr} -> ${PR_LOW}`, med);
        } else if (shown > BUDGET_MIN) fewer(med, BUDGET_MIN);
        else return false;
        return true;
    }
    /* A slow spell (another program's, say) should not cost the live shadows for good. How far apart the frames
     * come says nothing of the room there is, as they wait for the display, so a few are timed, but seldom. */
    let wait = 15e3, again = 0;
    function up(med) {
        const pr = renderer.getPixelRatio();
        if (app.quadBudget < BUDGET_SOFT || (pr >= PR_MIN && app.quadBudget < BUDGET_MAX)) {
            app.quadBudget = Math.min(BUDGET_MAX, app.quadBudget * 1.15);
            say(`quad budget -> ${(app.quadBudget / 1e6).toFixed(2)} M`, med);
        } else if (pr < PR_MAX) {
            setRatio(pr < PR_MIN ? PR_MIN : Math.min(PR_MAX, pr + 0.25));
            say(`pixel ratio ${pr} -> ${renderer.getPixelRatio()}`, med);
        } else if (shadowOn && !app.live && performance.now() > again) {
            const ms = timed();
            if (at1(ms) < PLAIN_FAST) setLive(true); else again = performance.now() + (wait *= 2);
            diag(`tried again: ${ms.toFixed(1)} ms a frame, live shadows ${app.live ? "on" : "off"}`);
        } else return false;
        return true;
    }

    /* While no tiles are loading (they make slow frames that say nothing about
     * the graphics): how long draws take to come, the gap since the last one
     * or, after a pause, the wait since this one was asked for (slow graphics
     * hold the next frame back). The median of 20, or of a second's worth. */
    let gaps = [], sum = 0, lastTs = 0, lastStep = 0;
    function adapt(ts, asked) {
        const gap = Math.min(ts - lastTs, ts - asked);
        lastTs = ts;
        if (app.map && app.map.inflight) { gaps = []; sum = 0; return; }
        gaps.push(gap);
        sum += gap;
        if (gaps.length < 20 && (gaps.length < 5 || sum < 1000)) return;
        const med = gaps.sort((a, b) => a - b)[gaps.length >> 1];
        gaps = []; sum = 0;
        if (ts - lastStep < (med > FAR_OVER ? 500 : 1500)) return;
        if (med > SLOW ? down(med) : med < FAST && up(med)) lastStep = ts;
    }
    Object.assign(app, { adapt, tryOut });
}
