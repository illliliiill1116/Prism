/* Daylight in rooms: what comes in at the doors and windows, spread through
 * the air inside. */
#include "prism.h"

/* A corner's sky light (bake) is what it sees of the sky itself, and none of
 * that shows under a third of it (LIGHT_MIN), so a room with the day at its
 * windows was as dark as a cave. Here the day is 1 in the air open to the
 * sky and, in every voxel under a roof within ROOM_REACH steps of it, the
 * mean of the six about it, a solid one giving back ROOM_WALL of the voxel's
 * own: it falls off away from the opening, the slower the larger that is,
 * goes round corners, and is even where a few rays to a small window would
 * be blotches. Solved by sweeps in and out from the openings. */
#define ROOM_REACH 48
#define ROOM_ROOF 20 /* a roof no higher than this over a voxel makes it indoors: SKY_RANGE */
#define ROOM_WALL 0.80f
#define ROOM_SWEEPS 48
#define ROOM_OVER 1.5f

/* As light it is ROOM_MAX of the logarithm, as an eye used to the room has
 * it, with a few ten thousandths of the day (ROOM_DIM) still seen. */
#define ROOM_DIM 0.0001f

/* That logarithm in ROOM_LEVELS steps, a straight line between them: made by
 * multiplying alone, so every build of prism has the same. */
static float room_u[ROOM_LEVELS + 1];
static float room_log(float u) {
    int a = 0, b = ROOM_LEVELS;
    while (b - a > 1) { int m = (a + b) / 2; if (u < room_u[m]) b = m; else a = m; }
    return (float)a + (u - room_u[a]) / (room_u[b] - room_u[a]);
}

#define RB 8 /* the voxels' numbers, by RB^3 brick of the grid */
#define RBW (GW / RB)
static int32_t **brick;
static size_t nbrick;
static uint64_t *roofed; /* under one, by voxel */
static float *day; /* by number */

/* The columns it is worked out in, as room_fill has them of the grid (the
 * second corner past the last): room_box and ROOM_REACH about it, as if
 * walled in at the edge. */
int room_box[4] = { INT_MIN, INT_MIN, INT_MAX, INT_MAX };
static int bx0, bz0, bx1, bz1;
static int in_grid(long long v) { return v < 0 ? 0 : v > GW ? GW : (int)v; }

static inline int solid(int x, int y, int z) {
    if (!occ_at(x, y, z)) return 0;
    const state_t *s = &states[gget(x, y, z)];
    return !s->shape || s->shape->full_cube;
}
/* -1 solid, -2 open to the sky, -3 under a roof but out of reach, else its number in day */
static inline int32_t room_at(int x, int y, int z) {
    if (x < bx0 || z < bz0 || x >= bx1 || z >= bz1 || y < 0) return -1;
    if (y >= grid_h) return -2;
    if (y > coltop[z * GW + x]) return -2;
    size_t i = gidx(x, y, z);
    if (!(roofed[i >> 6] >> (i & 63) & 1)) return solid(x, y, z) ? -1 : -2;
    const int32_t *b = brick[((size_t)(y / RB) * RBW + (size_t)(z / RB)) * RBW + (size_t)(x / RB)];
    int32_t v = b ? b[((y % RB) * RB + z % RB) * RB + x % RB] : 0;
    return v ? v - 1 : solid(x, y, z) ? -1 : -3;
}

static const int D6[6][3] = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 0, 1 }, { 0, 0, -1 }, { 0, -1, 0 }, { 0, 1, 0 } };

typedef struct { uint16_t x, y, z; } rvox_t;

static void *grown(void *p, size_t n) {
    p = realloc(p, n);
    if (!p) { fprintf(stderr, "oom\n"); exit(1); }
    return p;
}

/* works out the day in every voxel of the window loaded (occ, coltop) */
void room_fill(void) {
    bx0 = in_grid((long long)room_box[0] - reg_x0 - ROOM_REACH);
    bz0 = in_grid((long long)room_box[1] - reg_z0 - ROOM_REACH);
    bx1 = in_grid((long long)room_box[2] - reg_x0 + ROOM_REACH + 1);
    bz1 = in_grid((long long)room_box[3] - reg_z0 + ROOM_REACH + 1);
    if (room_box[0] > room_box[2]) bx1 = bx0 = 0;
    double g = 1;
    for (int i = 0; i <= ROOM_LEVELS; i++, g *= 1.2115301825209805) room_u[i] = (float)((g - 1) * (double)ROOM_DIM);
    room_u[ROOM_LEVELS] = 1;
    if (brick) for (size_t i = 0; i < nbrick; i++) free(brick[i]);
    free(brick);
    nbrick = (size_t)RBW * RBW * (size_t)((grid_h + RB - 1) / RB);
    brick = calloc(nbrick, sizeof *brick);
    if (!brick) { fprintf(stderr, "oom\n"); exit(1); }
    free(roofed);
    roofed = calloc(((size_t)GW * GW * grid_h + 63) >> 6, sizeof *roofed);
    if (!roofed) { fprintf(stderr, "oom\n"); exit(1); }
    for (int z = bz0; z < bz1; z++)
        for (int x = bx0; x < bx1; x++)
            for (int y = coltop[z * GW + x], roof = y + ROOM_ROOF * 2; y >= 0; y--) {
                if (roof - y <= ROOM_ROOF) { size_t i = gidx(x, y, z); roofed[i >> 6] |= 1ull << (i & 63); }
                if (occ_at(x, y, z)) roof = y;
            }
    size_t n = 0, cap = 1 << 20;
    rvox_t *v = grown(NULL, cap * sizeof *v);
#define TAKE(X, Y, Z) do { \
        int32_t **b = &brick[((size_t)((Y) / RB) * RBW + (size_t)((Z) / RB)) * RBW + (size_t)((X) / RB)]; \
        if (!*b && !(*b = calloc(RB * RB * RB, sizeof **b))) { fprintf(stderr, "oom\n"); exit(1); } \
        if (n == cap) v = grown(v, (cap *= 2) * sizeof *v); \
        v[n] = (rvox_t){ (uint16_t)(X), (uint16_t)(Y), (uint16_t)(Z) }; \
        (*b)[(((Y) % RB) * RB + (Z) % RB) * RB + (X) % RB] = (int32_t)++n; } while (0)
    for (int z = bz0; z < bz1; z++)
        for (int x = bx0; x < bx1; x++) {
            /* under a roof, next to the open */
            for (int y = coltop[z * GW + x]; y >= 0; y--) {
                if (room_at(x, y, z) != -3) continue;
                int by = 0;
                for (int d = 0; d < 6 && !by; d++) by = room_at(x + D6[d][0], y + D6[d][1], z + D6[d][2]) == -2;
                if (by) TAKE(x, y, z);
            }
        }
    for (size_t at = 0, end = n, step = 1; at < n && step < ROOM_REACH; step++, end = n)
        for (; at < end; at++)
            for (int d = 0; d < 6; d++) {
                int x = v[at].x + D6[d][0], y = v[at].y + D6[d][1], z = v[at].z + D6[d][2];
                if (room_at(x, y, z) == -3) TAKE(x, y, z);
            }
    int32_t (*nb)[6] = grown(NULL, (n ? n : 1) * sizeof *nb);
    day = grown(day, (n ? n : 1) * sizeof *day);
    for (size_t i = 0; i < n; i++) {
        for (int d = 0; d < 6; d++) nb[i][d] = room_at(v[i].x + D6[d][0], v[i].y + D6[d][1], v[i].z + D6[d][2]);
        day[i] = 0;
    }
    for (int s = 0; s < ROOM_SWEEPS; s++)
        for (size_t k = 0; k < n; k++) {
            size_t i = s & 1 ? n - 1 - k : k;
            float sum = 0, of = 6;
            for (int d = 0; d < 6; d++) {
                int32_t j = nb[i][d];
                if (j >= 0) sum += day[j];
                else if (j == -2) sum += 1;
                else if (j == -1) of -= ROOM_WALL;
            }
            float u = sum / of, w = s ? ROOM_OVER : 1;
            u = day[i] + (u - day[i]) * w;
            day[i] = u < 0 ? 0 : u;
        }
    free(nb);
    free(v);
}

/* at p facing n, open of the SKY_RAYS clear: from the voxels before it,
 * by how near their middles are, a solid one half as light as the rest */
float room_day(const float p[3], const float n[3], int open) {
    float out = 1 - (float)open / (0.5f * SKY_RAYS);
    if (out <= 0) return 0;
    float q[3], f[3], sum = 0, of = 0, shut = 0;
    int b[3];
    for (int a = 0; a < 3; a++) {
        q[a] = p[a] + n[a] * 0.5f - 0.5f;
        b[a] = (int)floorf(q[a]);
        f[a] = q[a] - (float)b[a];
    }
    for (int k = 0; k < 8; k++) {
        float w = (k & 1 ? f[0] : 1 - f[0]) * (k & 2 ? f[1] : 1 - f[1]) * (k & 4 ? f[2] : 1 - f[2]);
        if (w < 1e-3f) continue;
        int32_t j = room_at(b[0] + (k & 1), b[1] + (k >> 1 & 1), b[2] + (k >> 2 & 1));
        if (j == -1) { shut += w; continue; }
        of += w;
        sum += w * (j == -2 ? 1 : j >= 0 ? day[j] : 0);
    }
    if (of <= 0) return 0;
    float u = sum / of;
    return ROOM_MAX * room_log(u) / ROOM_LEVELS * (1 - 0.5f * shut) * out;
}

/* The same from what the tiles keep, levels by voxel (rgrid_t, tiles.c).
 * room_ask: the voxels (at, blocks) a corner takes it from and how much of
 * each (w), P in 1/POS_Q block, as the tiles' vertices; returns how many. */
int room_ask(const int16_t P[3], const int n[3], int at[8][3], float w[8]) {
    int b[3], c = 0;
    float f[3];
    for (int a = 0; a < 3; a++) {
        const int q = P[a] + (n[a] - 1) * (int)POS_Q / 2;
        b[a] = (int)floorf((float)q / POS_Q);
        f[a] = (float)q / POS_Q - (float)b[a];
    }
    for (int k = 0; k < 8; k++) {
        const float g = (k & 1 ? f[0] : 1 - f[0]) * (k & 2 ? f[1] : 1 - f[1]) * (k & 4 ? f[2] : 1 - f[2]);
        if (g < 1e-3f) continue;
        for (int a = 0; a < 3; a++) at[c][a] = b[a] + (k >> a & 1);
        w[c++] = g;
    }
    return c;
}
/* what it has of theirs, lv, in 1/ROOM_Q */
float room_of(const uint8_t lv[8], const float w[8], int n, int open) {
    float sum = 0, of = 0, shut = 0;
    for (int k = 0; k < n; k++) {
        if (lv[k] == ROOM_SOLID) { shut += w[k]; continue; }
        of += w[k];
        sum += w[k] * room_u[lv[k]];
    }
    if (of <= 0) return 0;
    return ROOM_MAX * room_log(sum / of) / ROOM_LEVELS * (1 - 0.5f * shut) * (1 - (float)open / (0.5f * SKY_RAYS)) * (float)ROOM_Q;
}
/* the day in the voxel x, y, z (blocks, as the tiles' vertices), in levels; below 0 a solid one */
float room_level(int x, int y, int z) {
    const int32_t j = room_at(x + MARGIN + REG / 2, y - grid_y0 + vert_y0, z + MARGIN + REG / 2);
    return j == -1 ? -1 : j == -2 ? ROOM_LEVELS : j >= 0 ? room_log(day[j]) : 0;
}
