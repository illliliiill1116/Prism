/* The world grid: a region plus MARGIN blocks around it as state indices,
 * biomes, the occlusion bitsets the rays walk, and sky and block light
 * flooded through it (propagate_sky, propagate_block). */
#include "prism.h"

uint16_t *grid;   /* state index, 0 = air (state 0 is interned as air) */

typedef struct { char name[96]; float col[BC_COUNT][3]; } biome_t;

static biome_t biomes[256];

int nbiomes;

uint8_t *bgrid;

tint_ctx_t *tints;

float lin_to_srgb(float c) { return c <= 0.0031308f ? c * 12.92f : 1.055f * dpowf(c, 1 / 2.4f) - 0.055f; }

float srgb_to_lin(float c) { return c <= 0.04045f ? c / 12.92f : dpowf((c + 0.055f) / 1.055f, 2.4f); }

void rgb8_lin(const uint8_t c[3], float out[3]) {
    for (int i = 0; i < 3; i++) out[i] = srgb_to_lin(c[i] / 255.0f);
}

/* effects.water_color from the jar's biome JSON; the game default otherwise. */
static void biome_water(const char *bare, float out[3]) {
    uint8_t c[3] = { 0x3F, 0x76, 0xE4 };
    char path[256];
    snprintf(path, sizeof path, "data/minecraft/worldgen/biome/%s.json", bare);
    const zip_entry_t *e = zip_findz(&jarzip, path);
    uint8_t *buf = NULL; size_t len = 0;
    if (e && zip_extract(&jarzip, e, &buf, &len) == ZIP_OK) {
        json_pool_t pool; json_pool_init(&pool);
        json_value_t *root;
        if (json_parse(&pool, (const char *)buf, len, &root) == JSON_OK) {
            json_value_t *fx = json_object_getz(&pool, root, "effects");
            json_value_t *wc = fx ? json_object_getz(&pool, fx, "water_color") : NULL;
            if (wc && wc->type == JSON_STRING && wc->string.len == 7 && wc->string.ptr[0] == '#') {
                unsigned v = (unsigned)strtoul(wc->string.ptr + 1, NULL, 16);
                c[0] = (uint8_t)(v >> 16); c[1] = (uint8_t)(v >> 8); c[2] = (uint8_t)v;
            } else if (wc && wc->type == JSON_NUMBER) {
                unsigned v = (unsigned)wc->number;
                c[0] = (uint8_t)(v >> 16); c[1] = (uint8_t)(v >> 8); c[2] = (uint8_t)v;
            }
        }
        json_pool_free(&pool);
        free(buf);
    }
    rgb8_lin(c, out);
}

static uint8_t biome_id(const char *name, uint16_t len) {
    for (int i = 0; i < nbiomes; i++)
        if (strlen(biomes[i].name) == len && memcmp(biomes[i].name, name, len) == 0) return (uint8_t)i;
    if (nbiomes == 256 || len >= sizeof biomes[0].name) return 0;
    biome_t *b = &biomes[nbiomes];
    memcpy(b->name, name, len); b->name[len] = 0;
    tint_prepare(tints, name, len);
    const tint_biome_t *tb = tint_biome_get(tints, name, len);
    rgb8_lin(tb->grass, b->col[BC_GRASS]);
    rgb8_lin(tb->foliage, b->col[BC_FOLIAGE]);
    rgb8_lin(tb->dry, b->col[BC_DRY]);
    biome_water(strncmp(b->name, "minecraft:", 10) == 0 ? b->name + 10 : b->name, b->col[BC_WATER]);
    return (uint8_t)nbiomes++;
}

static inline const biome_t *biome_cell(int cx, int cy, int cz) {
    cx = cx < 0 ? 0 : cx >= BW ? BW - 1 : cx;
    cz = cz < 0 ? 0 : cz >= BW ? BW - 1 : cz;
    cy = cy < 0 ? 0 : cy >= BH ? BH - 1 : cy;
    return &biomes[bgrid[((size_t)cy * BW + (size_t)cz) * BW + (size_t)cx]];
}

/* Biome colour `bc` at grid point p, bilinear between 4x4 cell centres. */
void biome_color_at(int bc, const float p[3], float out[3]) {
    float u = p[0] / 4 - 0.5f, v = p[2] / 4 - 0.5f;
    int cx = (int)floorf(u), cz = (int)floorf(v), cy = (int)floorf((p[1] - 0.01f) / 4);
    float fu = u - cx, fv = v - cz;
    const float *c00 = biome_cell(cx, cy, cz)->col[bc], *c10 = biome_cell(cx + 1, cy, cz)->col[bc];
    const float *c01 = biome_cell(cx, cy, cz + 1)->col[bc], *c11 = biome_cell(cx + 1, cy, cz + 1)->col[bc];
    for (int i = 0; i < 3; i++)
        out[i] = (c00[i] * (1 - fu) + c10[i] * fu) * (1 - fv) + (c01[i] * (1 - fu) + c11[i] * fu) * fv;
}

uint64_t *occl;   /* 1 bit per voxel: blocks light */

uint64_t *focc;   /* 1 bit per voxel: a thin blocker (far_occl) */

/* 1 bit per voxel: a plant (up_lit), which lets some of the sun through
 * (see ray_far_vis) */
uint64_t *pocc;

uint64_t *gocc;

long chunks_loaded;

/* Sky light, 4 bits per voxel, much like Minecraft's: 15 above each
 * column's top occluder, then spreading sideways and down through open
 * voxels. (26.2 saves SkyLight for few sections.) Used only to drop caves,
 * as BlueMap does, and so it loses 1 per SKY_STEP steps, not per step as
 * the game's: the open air under a wide overhang (a floating island over
 * a ravine) is more than 15 steps from the sky, and read as a cave it took
 * the walls behind it out of the mesh. */
#define SKY_STEP 4
uint8_t *skyl;

int cave_y = CAVE_Y;

int16_t *coltop; /* highest occluder per column, -1 if none */

static inline void sky_set(size_t i, int v) {
    uint8_t *b = &skyl[i >> 1];
    *b = (uint8_t)((i & 1) ? ((*b & 0x0F) | (v << 4)) : ((*b & 0xF0) | v));
}

/* Block light, a byte per voxel: from each emitter, losing 1 per step
 * through anything but a full opaque block, as the game spreads it.
 * NULL when nothing in the grid gives off light. */
uint8_t *blkl;

emitter_t *emv;

uint32_t *emc;
uint32_t lamp_epoch;

int parse_chunk(const mca_region_t *r, int lx, int lz, nbt_pool_t *pool, nbt_tag_t **root) {
    mca_chunk_loc_t loc;
    mca_result_t e = mca_region_get_loc(r, lx, lz, &loc);
    if (e != MCA_OK) return e;
    if (!mca_chunk_present(&loc)) return MCA_ERR_EMPTY;
    return mca_region_parse_chunk(r, lx, lz, pool, root);
}

/* Whether palette entry p is one of the airs (without interning it) */
static int palette_air(const nbt_pool_t *pool, const nbt_tag_t *pal, uint32_t p) {
    const char *name; uint16_t nlen;
    if (chunk_palette_entry_name(pool, pal, p, &name, &nlen) != CHUNK_OK) return 1;
    static const char *const AIRS[] = { "minecraft:air", "minecraft:cave_air", "minecraft:void_air" };
    for (int k = 0; k < 3; k++)
        if ((size_t)nlen == strlen(AIRS[k]) && memcmp(name, AIRS[k], nlen) == 0) return 1;
    return 0;
}

void load_chunk(nbt_pool_t *pool, nbt_tag_t *root, int gx0, int gz0) {
    nbt_tag_t *sections = nbt_compound_getz(pool, root, "sections");
    for (uint32_t s = 0; sections && s < sections->child_count; s++) {
        nbt_tag_t *sec = nbt_child_at(pool, sections, s);
        nbt_tag_t *yt = nbt_compound_getz(pool, sec, "Y");
        if (!yt) continue;
        int wy = yt->v_byte * 16, sy = wy - grid_y0;
        uint16_t idx[CHUNK_BLOCKS_PER_SECTION];
        const nbt_tag_t *pal;
        if (chunk_decode_block_states(pool, sec, idx, &pal) != CHUNK_OK) continue;
        uint32_t npal = pal->child_count < 4096 ? pal->child_count : 4096;
        /* past the grid (a dimension taller than the usual): grown to it,
         * unless the section is empty */
        if (sy < 0 || sy >= grid_h) {
            uint8_t air[4096];
            int solid = 0;
            for (uint32_t p = 0; p < npal; p++) solid |= !(air[p] = palette_air(pool, pal, p));
            if (!solid) continue;
            if (grid_cover(wy, wy + 16)) {
                long n = 0;
                for (int i = 0; i < 4096; i++) n += idx[i] < npal && !air[idx[i]];
                if (n && wy < grid_dropped_lo) grid_dropped_lo = wy;
                if (n && wy + 15 > grid_dropped_hi) grid_dropped_hi = wy + 15;
                grid_dropped += n;
                continue;
            }
            sy = wy - grid_y0;
        }
        uint32_t map[4096];
        for (uint32_t p = 0; p < npal; p++) map[p] = intern_state(pool, pal, p);
        for (int i = 0; i < 4096; i++) {
            int x = i & 15, z = (i >> 4) & 15, y = i >> 8;
            int gx = gx0 + x, gz = gz0 + z;
            if (gx < 0 || gz < 0 || gx >= GW || gz >= GW) continue;
            grid[gidx(gx, sy + y, gz)] = (uint16_t)(idx[i] < npal ? map[idx[i]] : 0);
        }
        uint16_t bidx[CHUNK_BIOMES_PER_SECTION];
        const nbt_tag_t *bpal;
        if (chunk_decode_biomes(pool, sec, bidx, &bpal) == CHUNK_OK) {
            uint8_t bmap[64];
            uint32_t nb = bpal->child_count < 64 ? bpal->child_count : 64;
            for (uint32_t p = 0; p < nb; p++) {
                const nbt_tag_t *t = nbt_child_at(pool, bpal, p);
                bmap[p] = t->type == NBT_STRING ? biome_id(t->string.data, (uint16_t)t->string.len) : 0;
            }
            for (int i = 0; i < 64; i++) {
                int x = i & 3, z = (i >> 2) & 3, y = i >> 4;
                int bx = gx0 / 4 + x, bz = gz0 / 4 + z, by = sy / 4 + y;
                if (bx < 0 || bz < 0 || bx >= BW || bz >= BW || by < 0 || by >= BH) continue;
                bgrid[((size_t)by * BW + (size_t)bz) * BW + (size_t)bx] = bidx[i] < nb ? bmap[bidx[i]] : 0;
            }
        }
    }
    load_block_entities(pool, root);
    nbt_pool_free(pool);
    chunks_loaded++;
}

/* Doubles a full ring queue of capacity *cap (a power of two), its
 * entries [*h, *t) moved to the start. */
static uint32_t *grow_ring(uint32_t *q, size_t *cap, size_t *h, size_t *t) {
    size_t n = *t - *h, c = *cap * 2;
    uint32_t *nq = xmalloc(c * sizeof *nq);
    for (size_t k = 0; k < n; k++) nq[k] = q[(*h + k) & (*cap - 1)];
    free(q);
    *cap = c; *h = 0; *t = n;
    return nq;
}

/* What stops the sky light: a whole occluding block. A slab or a stair
 * lets it in (its own voxel is half open), as do the voxels under it: the
 * light here only says what is a cave, and a roof of slabs over the
 * world's floor is not one. */
static inline int sky_block(int x, int y, int z) {
    if (!occ_at(x, y, z)) return 0;
    const state_t *s = &states[gget(x, y, z)];
    return !s->shape || s->shape->full_cube;
}

/* the BFS queue: a ring; full, it doubles (a world over the void lights
 * everything under it at once) */
typedef struct { uint32_t *q; size_t cap, h, t; } ring_t;
static ring_t ring_new(void) {
    ring_t r = { xmalloc(((size_t)1 << 22) * sizeof(uint32_t)), (size_t)1 << 22, 0, 0 };
    return r;
}
static void ring_push(ring_t *r, size_t i) {
    if (r->t - r->h == r->cap) r->q = grow_ring(r->q, &r->cap, &r->h, &r->t);
    r->q[r->t++ & (r->cap - 1)] = (uint32_t)i;
}

static const int SKY_D[6][3] = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 0, 1 }, { 0, 0, -1 }, { 0, -1, 0 }, { 0, 1, 0 } };

/* Breadth first from the seeds in r (at 15), one step's ring at a time: a
 * voxel is reached first by its shortest way, at 15 - steps / SKY_STEP,
 * and raised to that where an earlier flood left it lower. Frees r. */
static long sky_flood(ring_t *r) {
    long visited = 0, steps = 0;
    size_t ring = r->t - r->h;
    while (r->h != r->t) {
        if (!ring) { steps++; ring = r->t - r->h; }
        ring--;
        uint32_t i = r->q[r->h++ & (r->cap - 1)];
        int x = (int)(i % GW), z = (int)((i / GW) % GW), y = (int)(i / ((size_t)GW * GW));
        int lv = 15 - (int)((steps + 1) / SKY_STEP);
        if (lv < 1) break;
        for (int d = 0; d < 6; d++) {
            int nx = x + SKY_D[d][0], ny = y + SKY_D[d][1], nz = z + SKY_D[d][2];
            if (nx < 0 || nz < 0 || nx >= GW || nz >= GW || ny < 0 || ny >= grid_h) continue;
            if (ny > coltop[nz * GW + nx] || sky_block(nx, ny, nz)) continue;
            size_t j = gidx(nx, ny, nz);
            if (((skyl[j >> 1] >> ((j & 1) * 4)) & 15) >= lv) continue;
            sky_set(j, lv);
            ring_push(r, j);
            visited++;
        }
    }
    free(r->q);
    return visited;
}

/* Seeds: each column from its top occluder down through what lets the sky
 * in, and open voxels in direct sky light next to an open voxel that is
 * not (under an overhang, at a cave mouth). BFS from there. */
long propagate_sky(void) {
    size_t nvox = (size_t)GW * GW * grid_h;
    memset(skyl, 0, nvox / 2);
    if (!coltop) coltop = xmalloc((size_t)GW * GW * sizeof *coltop);
    for (int z = 0; z < GW; z++)
        for (int x = 0; x < GW; x++) {
            int t = -1;
            for (int y = occ_top; y >= 0; y--)
                if (occ_at(x, y, z)) { t = y; break; }
            coltop[z * GW + x] = (int16_t)t;
        }
    ring_t r = ring_new();
    for (int z = 0; z < GW; z++)
        for (int x = 0; x < GW; x++) {
            int top = coltop[z * GW + x], hi = top;
            for (int d = 0; d < 4; d++) {
                int nx = x + SKY_D[d][0], nz = z + SKY_D[d][2];
                if (nx < 0 || nz < 0 || nx >= GW || nz >= GW) continue;
                if (coltop[nz * GW + nx] > hi) hi = coltop[nz * GW + nx];
            }
            for (int y = top + 1; y <= hi && y < grid_h; y++) ring_push(&r, gidx(x, y, z));
            for (int y = top; y >= 0 && !sky_block(x, y, z); y--) {
                sky_set(gidx(x, y, z), 15);
                ring_push(&r, gidx(x, y, z));
            }
        }
    return sky_flood(&r);
}

/* The open air at cave_y and over it is not a cave, nor what is under it
 * within the sky's reach, however far from the sky itself: a bridge, a
 * ship or a giant statue standing over the ground roofs the air under it,
 * which the light from its sides could not reach, and read as caves the
 * ground under them was cut out of the mesh. A cave's roof is under that
 * line. Run once cave_y is known (see bake_region), from each open voxel
 * at the line that is not already in direct sky light. */
long sky_from_cave_y(void) {
    int line = cave_y - grid_y0;
    if (line < 0 || line >= grid_h) return 0;
    ring_t r = ring_new();
    for (int z = 0; z < GW; z++)
        for (int x = 0; x < GW; x++) {
            if (line > coltop[z * GW + x] || sky_block(x, line, z)) continue;
            size_t i = gidx(x, line, z);
            if (((skyl[i >> 1] >> ((i & 1) * 4)) & 15) == 15) continue;
            sky_set(i, 15);
            ring_push(&r, i);
        }
    return sky_flood(&r);
}

/* Brightest first, so each voxel is written once, with its final level. */
long propagate_block(void) {
    size_t nvox = (size_t)GW * GW * grid_h;
    struct { uint32_t *v; size_t n, c; } bk[16] = { 0 };
#define BPUSH(l, i) do { if (bk[l].n == bk[l].c) { bk[l].c = bk[l].c ? bk[l].c * 2 : 4096; \
        bk[l].v = realloc(bk[l].v, bk[l].c * sizeof *bk[l].v); if (!bk[l].v) { fprintf(stderr, "oom\n"); exit(1); } } \
        bk[l].v[bk[l].n++] = (uint32_t)(i); } while (0)
    long seeds = 0;
    /* a window loaded before this one left its own, of its grid's height */
    static size_t blkl_n;
    if (blkl && blkl_n != nvox) { free(blkl); blkl = NULL; }
    if (blkl) memset(blkl, 0, nvox);
    free(emv);
    emv = NULL;
    const size_t ncell = (size_t)EMIT_CW * EMIT_CW * EMIT_CH;
    free(emc);
    lamp_epoch++;
    emc = calloc(ncell + 1, sizeof *emc);
    if (!emc) { fprintf(stderr, "oom\n"); exit(1); }
    for (size_t i = 0; i < nvox; i++) {
        if (!(i & 63) && grid_air64(i)) { i += 63; continue; }
        int e = states[grid[i]].emit;
        if (!e) continue;
        if (!blkl) { blkl = calloc(nvox, 1); blkl_n = nvox; }
        if (!blkl) { fprintf(stderr, "oom\n"); exit(1); }
        blkl[i] = (uint8_t)e;
        BPUSH(e, i);
        seeds++;
    }
    static const int D[6][3] = { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 0, 1 }, { 0, 0, -1 }, { 0, -1, 0 }, { 0, 1, 0 } };
    for (int lv = 15; lv > 1; lv--)
        for (size_t k = 0; k < bk[lv].n; k++) {
            uint32_t i = bk[lv].v[k];
            if (blkl[i] != lv) continue;
            int x = (int)(i % GW), z = (int)((i / GW) % GW), y = (int)(i / ((size_t)GW * GW));
            for (int d = 0; d < 6; d++) {
                int nx = x + D[d][0], ny = y + D[d][1], nz = z + D[d][2];
                if (nx < 0 || nz < 0 || nx >= GW || nz >= GW || ny < 0 || ny >= grid_h) continue;
                size_t j = gidx(nx, ny, nz);
                if (blkl[j] >= lv - 1 || states[grid[j]].cull) continue;
                blkl[j] = (uint8_t)(lv - 1);
                BPUSH(lv - 1, j);
            }
        }
#undef BPUSH
    for (int l = 0; l < 16; l++) free(bk[l].v);
    if (seeds) {
        emv = malloc((size_t)seeds * sizeof *emv);
        if (!emv) { fprintf(stderr, "oom\n"); exit(1); }
        uint32_t *at = xmalloc(ncell * sizeof *at);
        for (int pass = 0; pass < 2; pass++) {
            if (pass) {
                for (size_t c = 0, sum = 0; c <= ncell; c++) { size_t n = emc[c]; emc[c] = (uint32_t)sum; sum += n; }
                memcpy(at, emc, ncell * sizeof *at);
            }
            for (size_t i = 0; i < nvox; i++) {
                if (!(i & 63) && grid_air64(i)) { i += 63; continue; }
                int e = states[grid[i]].emit;
                if (!e) continue;
                int x = (int)(i % GW), z = (int)((i / GW) % GW), y = (int)(i / ((size_t)GW * GW));
                size_t c = ((size_t)(y / EMIT_CELL) * EMIT_CW + z / EMIT_CELL) * EMIT_CW + x / EMIT_CELL;
                if (!pass) emc[c]++;
                else emv[at[c]++] = (emitter_t){ (uint16_t)x, (uint16_t)y, (uint16_t)z, (uint8_t)e };
            }
        }
        free(at);
    }
    return seeds;
}
