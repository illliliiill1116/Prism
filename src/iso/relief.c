/*
 * relief: the lie of the land, for prism iso's light (isodraw.c), after the
 * 2.5D renderer's. By the mesh alone every block's top is lit alike, so from
 * afar a hill is as flat as a field. Here each column of the window gets, on
 * top of that, how far the ground there turns to the sun, a soft shadow
 * from the land towards the sun, wider the farther off that is, and the
 * share of the sky the land about it leaves. The turn is evened out over
 * each shelf (the columns of one height), so that it changes where the
 * blocks step: a gradient across flat grass, with no edge to it, looks soft,
 * as if sprayed on. All of it reads no farther than the window reaches past
 * its core (MARGIN blocks), so pictures drawn window by window have no seams.
 */
#include "prism.h"

/* the ground's slope is a plane fitted through the columns about it, at three
 * sizes: a tree's crown, a slope, a hillside; and how much each counts */
#define TURN_CROWN 0.4f
#define TURN_SLOPE 0.6f
#define TURN_HILL 1.0f
#define TURN_MAX 1.35f
#define SHELF_PASSES 6    /* evened out this often, over columns 1, 1, 2, 2, 4, 4 apart */
#define SHADE 0.9f       /* how dark the soft shadow is */
#define SHADE_FAR 32     /* columns it is looked for over: MARGIN at most */
#define SHADE_EDGE 7.5f  /* its edge: smaller is softer */
#define SKY_SHUT 0.6f    /* how dark it is where no sky is left */
#define SKY_FAR 15
#define SKY_RISE 1.2f    /* the rays to the sky: blocks up a column */
#define SKY_EDGE 2.0f

_Static_assert(SHADE_FAR <= MARGIN && SKY_FAR <= MARGIN, "relief reads past the window's margin");

static float clampf(float x, float a, float b) { return x < a ? a : x > b ? b : x; }

#define COL(x, z) ((size_t)(z) * GW + (size_t)(x))

static int16_t *surf;   /* the column's top, or its water's; -1 none (coltop's) */
static uint8_t *wet;
static float *turn[2];  /* the turn to the sun, + or - of flat ground's light; the shelf passes go to and fro */
static float *raw;      /* the shadow, sky, before they are smoothed */
static float *rel_sun, *rel_sky;

typedef struct {
    const float *sun;
    int step, z0, z1;
} rjob_t;

/* How far the ground at x, z turns to the sun, next to flat ground (0), by
 * the columns up to r steps of step about it. Those that rise or fall more
 * than lim a block are walls and roofs, not its slope. */
static float turn_at(const float sun[3], int x, int z, int r, int step, float lim) {
    int h = surf[COL(x, z)];
    float sxx = 0, szz = 0, sxh = 0, szh = 0;
    for (int j = -r; j <= r; j++)
        for (int i = -r; i <= r; i++) {
            int dx = i * step, dz = j * step, xx = x + dx, zz = z + dz;
            if (i * i + j * j > r * r + 1 || xx < 0 || zz < 0 || xx >= GW || zz >= GW) continue;
            int g = surf[COL(xx, zz)];
            float e = (float)(g - h), m = 1 + lim * (float)(abs(dx) > abs(dz) ? abs(dx) : abs(dz));
            if (g < 0 || e > m || e < -m) continue;
            sxx += (float)(dx * dx); szz += (float)(dz * dz);
            sxh += (float)dx * e; szh += (float)dz * e;
        }
    float gx = sxx > 0 ? sxh / sxx : 0, gz = szz > 0 ? szh / szz : 0, nl = sqrtf(1 + gx * gx + gz * gz);
    float up = fmaxf(sun[1], 0.25f);
    return (sun[1] - gx * sun[0] - gz * sun[2]) / (nl * up) - sun[1] / up;
}

/* 1 where the way from the top of x, z, rising rise a column of ux, uz, is
 * clear, 0 where the land is in it, between them where it only just is. */
static float clear_way(int x, int z, float ux, float uz, float rise, int from, int to, float edge) {
    int h = surf[COL(x, z)];
    float k = 1;
    for (int t = from; t <= to; t++) {
        int xx = x + (int)floorf(ux * (float)t + 0.5f), zz = z + (int)floorf(uz * (float)t + 0.5f);
        if (xx < 0 || zz < 0 || xx >= GW || zz >= GW) break;
        int g = surf[COL(xx, zz)];
        if (g < 0) continue;
        float c = (float)h + rise * (float)t - (float)g;
        if (c < 0) return 0;
        k = fminf(k, edge * c / (float)t);
    }
    return k * k * (3 - 2 * k);
}

static void surface(int x, int z) {
    size_t i = COL(x, z);
    int t = coltop[i], y0 = t < mesh_y0 - 1 ? mesh_y0 - 1 : t, y = y0; /* a bed cut away (--ymin): its water stands on the cut */
    if (t >= 0) while (y + 1 < grid_h && states[grid[gidx(x, y + 1, z)]].fluid == FLUID_WATER) y++;
    wet[i] = y > y0;
    surf[i] = (int16_t)(wet[i] ? y : t);
}

static void light_raw(const rjob_t *J, int x, int z) {
    static const int DIR8[8][2] = { { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 }, { 1, 1 }, { 1, -1 }, { -1, 1 }, { -1, -1 } };
    const float *D = J->sun;
    size_t i = COL(x, z);
    raw[i * 2] = raw[i * 2 + 1] = 1;
    turn[0][i] = 0;
    if (surf[i] < 0) return;
    if (!wet[i])
        turn[0][i] = TURN_CROWN * turn_at(D, x, z, 2, 1, 2) + TURN_SLOPE * turn_at(D, x, z, 4, 1, 1.5f)
                     + TURN_HILL * turn_at(D, x, z, 4, 4, 1.5f);
    float hl = sqrtf(D[0] * D[0] + D[2] * D[2]), ux = hl > 1e-4f ? D[0] / hl : 0, uz = hl > 1e-4f ? D[2] / hl : 0;
    float lit = clear_way(x, z, ux, uz, D[1] / fmaxf(hl, 1e-4f), 2, SHADE_FAR, SHADE_EDGE), sky = 0;
    for (int r = 0; r < 8; r++)
        sky += clear_way(x, z, (float)DIR8[r][0], (float)DIR8[r][1], SKY_RISE * (r >= 4 ? 1.4142f : 1), 1, SKY_FAR, SKY_EDGE) / 8;
    raw[i * 2] = 1 - (1 - lit) * SHADE;
    raw[i * 2 + 1] = 1 - (1 - sky) * SKY_SHUT;
}

/* the turn, evened out over the shelf: a pass over the columns of its height */
static void shelf(int pass, int x, int z) {
    const float *from = turn[pass & 1];
    size_t i = COL(x, z);
    int d = 1 << (pass / 2);
    float a = 0, n = 0;
    for (int zz = z - d; zz <= z + d; zz += d)
        for (int xx = x - d; xx <= x + d; xx += d) {
            if (xx < 0 || zz < 0 || xx >= GW || zz >= GW || surf[COL(xx, zz)] != surf[i]) continue;
            a += from[COL(xx, zz)];
            n++;
        }
    turn[!(pass & 1)][i] = a / n;
}

/* smoothed over the columns next to it, of its height */
static void light_smooth(int x, int z) {
    size_t i = COL(x, z);
    float a = 0, b = 0, w = 0;
    for (int dz = -1; dz <= 1; dz++)
        for (int dx = -1; dx <= 1; dx++) {
            int xx = x + dx, zz = z + dz;
            if (xx < 0 || zz < 0 || xx >= GW || zz >= GW) continue;
            size_t q = COL(xx, zz);
            if (surf[q] < 0 || surf[q] != surf[i]) continue;
            float k = (float)((2 - abs(dx)) * (2 - abs(dz)));
            a += k * clampf(1 + turn[SHELF_PASSES & 1][q], 0, TURN_MAX) * raw[q * 2]; b += k * raw[q * 2 + 1]; w += k;
        }
    rel_sun[i] = w > 0 ? a / w : 1;
    rel_sky[i] = w > 0 ? b / w : 1;
}

static void *relief_worker(void *arg) {
    const rjob_t *J = arg;
    for (int z = J->z0; z < J->z1; z++)
        for (int x = 0; x < GW; x++) switch (J->step) {
            case 0: surface(x, z); break;
            case 1: light_raw(J, x, z); break;
            case 2 + SHELF_PASSES: light_smooth(x, z); break;
            default: shelf(J->step - 2, x, z);
            }
    return NULL;
}

/* Of the window loaded; sun: towards it. */
void relief_build(const float sun[3], int nthreads) {
    size_t n = (size_t)GW * GW;
    if (!surf) {
        surf = xmalloc(n * sizeof *surf);
        wet = xmalloc(n);
        for (int k = 0; k < 2; k++) turn[k] = xmalloc(n * sizeof *turn[k]);
        raw = xmalloc(n * 2 * sizeof *raw);
        rel_sun = xmalloc(n * sizeof *rel_sun);
        rel_sky = xmalloc(n * sizeof *rel_sky);
    }
    pthread_t th[256];
    rjob_t J[256];
    for (int step = 0; step < 3 + SHELF_PASSES; step++) {
        for (int i = 0; i < nthreads; i++) {
            J[i] = (rjob_t){ sun, step, GW * i / nthreads, GW * (i + 1) / nthreads };
            pthread_create(&th[i], NULL, relief_worker, &J[i]);
        }
        for (int i = 0; i < nthreads; i++) pthread_join(th[i], NULL);
    }
}

/* How much of the sun and the sky a corner at p (the mesh's) gets: the mean
 * of the columns about it whose top it is near, the nearest counting most
 * (a step's edge is its own shelf's), or whose water it is under; 1, 1 where
 * there are none (a wall's foot, a room). */
void relief_at(const float p[3], float *sun, float *sky) {
    int cx = (int)floorf(p[0] + 0.5f) + MARGIN + REG / 2, cz = (int)floorf(p[2] + 0.5f) + MARGIN + REG / 2;
    float y = p[1] + (float)(vert_y0 - grid_y0), a = 0, b = 0, n = 0;
    for (int k = 0; k < 16; k++) {
        int i = k & 3, j = k >> 2, x = cx - 2 + i, z = cz - 2 + j;
        if (x < 0 || z < 0 || x >= GW || z >= GW) continue;
        size_t q = COL(x, z);
        float top = (float)surf[q] + 1;
        if (surf[q] < 0 || (fabsf(top - y) > 3.5f && !(wet[q] && y <= top))) continue;
        float w = (i == 1 || i == 2 ? 1 : 0.4f) * (j == 1 || j == 2 ? 1 : 0.4f) / (0.02f + (top - y) * (top - y));
        a += w * rel_sun[q]; b += w * rel_sky[q]; n += w;
    }
    *sun = n > 0 ? a / n : 1;
    *sky = n > 0 ? b / n : 1;
}

/* How much of the sun the water at grid x, z gets. */
float relief_water(double x, double z) {
    int x0 = (int)floor(x - 0.5), z0 = (int)floor(z - 0.5);
    float fx = (float)(x - 0.5 - x0), fz = (float)(z - 0.5 - z0), s = 0, n = 0;
    for (int k = 0; k < 4; k++) {
        int xx = x0 + (k & 1), zz = z0 + (k >> 1);
        if (xx < 0 || zz < 0 || xx >= GW || zz >= GW || !wet[COL(xx, zz)]) continue;
        float w = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fz : 1 - fz);
        s += w * rel_sun[COL(xx, zz)]; n += w;
    }
    return n > 0 ? s / n : 1;
}
