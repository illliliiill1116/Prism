/* anim.bin: what moves in the viewer: the frames of the animated block
 * textures (atlas.png has each one's first) and where flames and smoke
 * rise, which in the game are particles, in its code and not in the jar's
 * models; and the lanterns, still, but casting shadows as flames do (the
 * viewer's lamps.js). Optional, as solid.bin is.
 *
 * "PANM", u32 2 (1: without the lanterns), then zlib-deflated, little-endian:
 * u16 textures, each: u16 x, y in the atlas (of the texture itself, inside
 *   its cell), u16 w, h, u16 frames, u16 steps, u16 1 to blend from a step
 *   to the next; per step u16 frame, u16 ticks (1/20 s); the frames, RGBA;
 * SPRITES x 16x16 RGBA (see SPRITE), clear if the jar has none;
 * NTILES x u8, whether an animated texture or a flame is in the tile;
 * u32 points, each: u16 x, z (1/64 block from the region's corner), i16 y
 *   (1/16 block, the world's), u16 kind (FX_*). */
#include "prism.h"

enum { FX_FLAME, FX_SOUL, FX_COPPER, FX_CANDLE, FX_CAMP, FX_SIGNAL, FX_FIRE, FX_LANTERN, FX_SOUL_LANTERN };

/* the particles' textures: n of them, %d counting from 0 */
static const struct { const char *ref; int n; } SPRITE[] = {
    { "minecraft:particle/flame", 1 }, { "minecraft:particle/soul_fire_flame", 1 },
    { "minecraft:particle/copper_fire_flame", 1 }, { "minecraft:particle/generic_%d", 8 },
    { "minecraft:particle/big_smoke_%d", 12 },
};

static void put(bytes_t *b, uint32_t v, int n) {
    uint8_t p[4];
    for (int i = 0; i < n; i++) p[i] = (uint8_t)(v >> (8 * i));
    bput(b, p, (size_t)n);
}

static int num(const json_pool_t *pool, const json_value_t *obj, const char *key, int dflt) {
    const json_value_t *v = json_object_getz(pool, obj, key);
    return v && v->type == JSON_NUMBER ? (int)v->number : dflt;
}

/* The texture's animation, from its .mcmeta, appended to b; 0 if it has none */
static int put_texture(bytes_t *b, const texslot_t *s) {
    size_t len = 0;
    const canvas_t *t = s->tex;
    if (t->height < 2 * t->width || t == tex_water) return 0; /* the viewer draws water itself */
    const char *key = blockmodel_texture_path(reg, t, &len);
    if (!key) return 0;
    char path[512];
    snprintf(path, sizeof path, "%.*s.mcmeta", (int)len, key);
    json_pool_t pool;
    uint8_t *buf;
    const json_value_t *root = jar_json(path, &pool, &buf);
    const json_value_t *a = root ? json_object_getz(&pool, root, "animation") : NULL;
    int nf = (int)(t->height / t->width), ok = a && a->type == JSON_OBJECT;
    if (ok) {
        int time = num(&pool, a, "frametime", 1);
        const json_value_t *seq = json_object_getz(&pool, a, "frames"), *ip = json_object_getz(&pool, a, "interpolate");
        int ns = seq && seq->type == JSON_ARRAY ? (int)json_array_count(seq) : 0, listed = ns > 0;
        if (!listed) ns = nf;
        put(b, s->x + s->w / 2, 2); put(b, s->y + s->h / 2, 2);
        put(b, s->w, 2); put(b, s->h, 2);
        put(b, (uint32_t)nf, 2); put(b, (uint32_t)ns, 2);
        put(b, ip && ip->type == JSON_TRUE, 2);
        for (int i = 0; i < ns; i++) {
            int f = i, ticks = time;
            if (listed) {
                const json_value_t *v = json_array_at(&pool, seq, (uint32_t)i);
                if (v->type == JSON_NUMBER) f = (int)v->number;
                else if (v->type == JSON_OBJECT) { f = num(&pool, v, "index", 0); ticks = num(&pool, v, "time", time); }
            }
            put(b, (uint32_t)(f < 0 || f >= nf ? 0 : f), 2);
            put(b, (uint32_t)(ticks < 1 ? 1 : ticks > 65535 ? 65535 : ticks), 2);
        }
        for (uint32_t y = 0; y < (uint32_t)nf * t->width; y++) bput(b, canvas_row(t, y), (size_t)t->width * 4);
    }
    json_pool_free(&pool);
    free(buf);
    return ok;
}

static void put_sprite(bytes_t *b, const char *ref) {
    const canvas_t *t = blockmodel_texture(reg, ref, strlen(ref));
    static const uint8_t clear[4];
    for (uint32_t y = 0; y < 16; y++)
        for (uint32_t x = 0; x < 16; x++)
            bput(b, t ? canvas_row(t, y * t->height / 16) + x * t->width / 16 * 4 : clear, 4);
}

typedef struct { uint8_t moves, n, kind; float p[4][3]; } fx_t; /* p in blocks */

/* The flames of a block state, where the game's code puts them (TorchBlock,
 * WallTorchBlock, AbstractCandleBlock, CampfireBlock) */
static void state_fx(const state_t *s, fx_t *f) {
    if (s->air || !s->key) return;
    const char *k = strncmp(s->key, "minecraft:", 10) ? s->key : s->key + 10;
    size_t n = 0;
    while ((k[n] >= 'a' && k[n] <= 'z') || k[n] == '_') n++;
    #define ENDS(w) (n >= sizeof w - 1 && !memcmp(k + n - (sizeof w - 1), w, sizeof w - 1))
    #define IS(w) (n == sizeof w - 1 && ENDS(w))
    #define AT(i, x, y, z) (f->p[i][0] = (x), f->p[i][1] = (y), f->p[i][2] = (z))
    int soul = !strncmp(k, "soul_", 5), lit = strstr(s->key, "lit=true") != NULL;
    if (IS("torch") || IS("soul_torch") || IS("copper_torch")) {
        f->n = 1;
        f->kind = soul ? FX_SOUL : k[0] == 'c' ? FX_COPPER : FX_FLAME;
        AT(0, 0.5f, 0.7f, 0.5f);
    } else if (IS("wall_torch") || IS("soul_wall_torch") || IS("copper_wall_torch")) {
        f->n = 1;
        f->kind = soul ? FX_SOUL : k[0] == 'c' ? FX_COPPER : FX_FLAME;
        float dx = strstr(s->key, "facing=west") ? 0.27f : strstr(s->key, "facing=east") ? -0.27f : 0;
        float dz = strstr(s->key, "facing=north") ? 0.27f : strstr(s->key, "facing=south") ? -0.27f : 0;
        AT(0, 0.5f + dx, 0.92f, 0.5f + dz);
    } else if (ENDS("candle") && lit) {
        const char *c = strstr(s->key, "candles=");
        f->n = (uint8_t)(c && c[8] >= '1' && c[8] <= '4' ? c[8] - '0' : 1);
        f->kind = FX_CANDLE;
        AT(0, 0.5f, 0.5f, 0.5f);
        if (f->n == 2) { AT(0, 0.375f, 0.44f, 0.5f); AT(1, 0.625f, 0.5f, 0.44f); }
        if (f->n == 3) { AT(0, 0.5f, 0.313f, 0.625f); AT(1, 0.375f, 0.44f, 0.5f); AT(2, 0.56f, 0.5f, 0.44f); }
        if (f->n == 4) { AT(0, 0.44f, 0.313f, 0.56f); AT(1, 0.625f, 0.44f, 0.56f); AT(2, 0.375f, 0.44f, 0.375f); AT(3, 0.56f, 0.5f, 0.375f); }
    } else if (ENDS("candle_cake") && lit) {
        f->n = 1;
        f->kind = FX_CANDLE;
        AT(0, 0.5f, 1.0f, 0.5f);
    } else if ((IS("campfire") || IS("soul_campfire")) && lit) {
        f->n = 1;
        f->kind = strstr(s->key, "signal_fire=true") ? FX_SIGNAL : FX_CAMP;
        AT(0, 0.5f, 0.5f, 0.5f);
    } else if (IS("fire") || IS("soul_fire")) {
        f->n = 1;
        f->kind = FX_FIRE;
        AT(0, 0.5f, 0.6f, 0.5f);
    } else if (ENDS("lantern") && !IS("sea_lantern") && !IS("jack_o_lantern")) {
        f->n = 1;
        f->kind = soul ? FX_SOUL_LANTERN : FX_LANTERN;
        AT(0, 0.5f, strstr(s->key, "hanging=true") ? 0.28f : 0.22f, 0.5f);
    }
}

/* anim.bin's bytes for the region in grid, into file (the caller's to free) */
int pack_anim(bytes_t *file) {
    const int TB = TILE_CHUNKS * 16, TW = 32 / TILE_CHUNKS;
    bytes_t b = { 0 }, pts = { 0 };
    uint32_t ntex = 0, npts = 0;
    uint8_t *anim = calloc(nslots + 1, 1), tiles[NTILES] = { 0 };
    fx_t *fx = calloc(nstates + 1, sizeof *fx);
    if (!anim || !fx) return -1;
    put(&b, 0, 2);
    for (uint32_t i = 0; i < nslots; i++) if (put_texture(&b, &slots[i])) { anim[i] = 1; ntex++; }
    b.p[0] = (uint8_t)ntex; b.p[1] = (uint8_t)(ntex >> 8);
    for (size_t i = 0; i < sizeof SPRITE / sizeof *SPRITE; i++)
        for (int k = 0; k < SPRITE[i].n; k++) {
            char ref[64];
            if (SPRITE[i].n > 1) snprintf(ref, sizeof ref, SPRITE[i].ref, k); else snprintf(ref, sizeof ref, "%s", SPRITE[i].ref);
            put_sprite(&b, ref);
        }
    for (uint32_t i = 1; i < nstates; i++) {
        state_fx(&states[i], &fx[i]);
        fx[i].moves = fx[i].n || states[i].fluid == FLUID_LAVA;
        for (uint32_t e = 0; states[i].shape && e < states[i].shape->element_count; e++)
            for (int f = 0; f < FACE_COUNT; f++) {
                const canvas_t *t = states[i].shape->elements[e].faces[f].texture;
                if (t && anim[tex_slot(t)]) fx[i].moves = 1;
            }
    }
    for (int y = 0; y < grid_h; y++)
        for (int z = 0; z < REG; z++)
            for (int x = 0; x < REG; x++) {
                const fx_t *f = &fx[grid[gidx(x + MARGIN, y, z + MARGIN)]];
                if (!f->moves || is_cave(x + MARGIN, y, z + MARGIN)) continue;
                tiles[z / TB * TW + x / TB] = 1;
                for (int k = 0; k < f->n; k++, npts++) {
                    put(&pts, (uint32_t)lrintf((x + f->p[k][0]) * 64), 2);
                    put(&pts, (uint32_t)lrintf((z + f->p[k][2]) * 64), 2);
                    put(&pts, (uint32_t)(int32_t)lrintf((y + grid_y0 + f->p[k][1]) * 16), 2);
                    put(&pts, f->kind, 2);
                }
            }
    bput(&b, tiles, sizeof tiles);
    put(&b, npts, 4);
    if (pts.n) bput(&b, pts.p, pts.n);
    uLongf cap = compressBound(b.n);
    uint8_t *f = xmalloc(8 + cap);
    memcpy(f, "PANM\2\0\0\0", 8);
    int bad = compress2(f + 8, &cap, b.p, b.n, 6) != Z_OK;
    *file = (bytes_t){ f, 8 + cap, 8 + cap };
    free(b.p); free(pts.p); free(anim); free(fx);
    return bad ? -1 : 0;
}
