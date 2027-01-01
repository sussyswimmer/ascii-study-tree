// Words in letters that Tilth's own typefaces lack, on Linux: which installed font to take for a
// script, and a run drawn with it. Fontconfig picks, HarfBuzz shapes and FreeType draws, as the
// window package does for its own text. Without their headers both answers are "not available".
#include "desk.h"

#include <stdbool.h>
#include <string.h>

#if defined(__has_include)
#  if __has_include(<fontconfig/fontconfig.h>) && __has_include(<ft2build.h>) && __has_include(<hb.h>) && __has_include(<hb-ft.h>)
#    define TILTH_HAS_WORDS 1
#  endif
#endif

#if defined(TILTH_HAS_WORDS)

#include <fontconfig/fontconfig.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include <hb-ft.h>
#include <hb.h>

// Named to the linker only where the headers were there.
#define NEEDS(name, lib) static const char name[] __attribute__((used, section(".blood.deplibs"), aligned(1))) = lib
NEEDS(needs_fontconfig, "fontconfig");
NEEDS(needs_freetype, "freetype");
NEEDS(needs_harfbuzz, "harfbuzz");

// The next code point of a text, moving `at` past it. A broken byte is taken for U+FFFD.
static uint32_t next_cp(const uint8_t *s, size_t len, size_t *at) {
    uint8_t a = s[(*at)++];
    if (a < 0x80u) return a;
    uint32_t more = a >= 0xf0u ? 3u : a >= 0xe0u ? 2u : a >= 0xc0u ? 1u : 0u;
    if (more == 0u || *at + more > len) return 0xfffdu;
    uint32_t cp = a & (0x3fu >> more);
    for (uint32_t i = 0; i < more; i++) {
        if ((s[*at] & 0xc0u) != 0x80u) return 0xfffdu;
        cp = cp << 6 | (s[(*at)++] & 0x3fu);
    }
    return cp;
}

// Letters a font may lack without harm: blanks, joiners, direction marks and the marks that pick a letter's form.
static bool unseen(uint32_t cp) {
    return cp <= 0x20u || cp == 0xa0u || (cp >= 0x2000u && cp <= 0x200fu) || (cp >= 0x202au && cp <= 0x202eu) ||
           (cp >= 0x2060u && cp <= 0x206fu) || cp == 0x3000u || (cp >= 0xfe00u && cp <= 0xfe0fu);
}

static FcCharSet *letters_of(const uint8_t *text, size_t len) {
    FcCharSet *set = FcCharSetCreate();
    if (!set) return NULL;
    for (size_t at = 0; at < len;) {
        uint32_t cp = next_cp(text, len, &at);
        if (!unseen(cp)) (void)FcCharSetAddChar(set, cp);
    }
    return set;
}

static bool holds(FcPattern *font, const FcCharSet *letters) {
    FcCharSet *has = NULL;
    return FcPatternGetCharSet(font, FC_CHARSET, 0, &has) == FcResultMatch && has && FcCharSetSubtractCount(letters, has) == 0u;
}

// The font the system would take for these letters in a plain sans, if one it has holds them all.
// Fontconfig puts the letters before the family, so a family the user set for everything gives way
// where it lacks them, and it knows the user's language, which decides between two fonts with Chinese letters.
static FcPattern *match(const FcCharSet *letters) {
    if (!FcInit() || FcCharSetCount(letters) == 0u) return NULL;
    FcPattern *want = FcPatternBuild(NULL, FC_FAMILY, FcTypeString, (const FcChar8 *)"sans-serif", FC_WEIGHT, FcTypeInteger,
                                     FC_WEIGHT_REGULAR, FC_SCALABLE, FcTypeBool, FcTrue, (char *)NULL);
    if (!want) return NULL;
    (void)FcPatternAddCharSet(want, FC_CHARSET, letters);
#ifdef FC_COLOR
    (void)FcPatternAddBool(want, FC_COLOR, FcFalse);
#endif
    (void)FcConfigSubstitute(NULL, want, FcMatchPattern);
    FcDefaultSubstitute(want);
    FcResult how = FcResultNoMatch;
    FcPattern *font = FcFontMatch(NULL, want, &how);
    FcPatternDestroy(want);
    FcBool scales = FcFalse;
    if (font && (!holds(font, letters) || FcPatternGetBool(font, FC_SCALABLE, 0, &scales) != FcResultMatch || !scales)) {
        FcPatternDestroy(font);
        font = NULL;
    }
    return font;
}

uint64_t tilth_desk_family(const uint8_t *letters, size_t len, uint8_t *out, size_t room) {
    if (!FcInit()) return 0;
    FcCharSet *set = letters_of(letters, len);
    if (!set) return 0;
    FcPattern *font = match(set);
    FcCharSetDestroy(set);
    FcChar8 *name = NULL;
    size_t n = 0;
    if (font && FcPatternGetString(font, FC_FAMILY, 0, &name) == FcResultMatch && name) {
        n = strlen((const char *)name);
        memcpy(out, name, n < room ? n : room);
    }
    if (font) FcPatternDestroy(font);
    return n;
}

// The semibold that the window finds under the family's name, asked for as the window asks.
int32_t tilth_desk_heavy(const uint8_t *family, size_t family_len, const uint8_t *letters, size_t letters_len) {
    char name[512];
    if (family_len >= sizeof name || !FcInit()) return 0;
    memcpy(name, family, family_len);
    name[family_len] = 0;
    FcPattern *want = FcPatternBuild(NULL, FC_FAMILY, FcTypeString, (const FcChar8 *)name, FC_WEIGHT, FcTypeInteger, FC_WEIGHT_SEMIBOLD, (char *)NULL);
    FcCharSet *set = letters_of(letters, letters_len);
    FcPattern *font = NULL;
    if (want && set) {
        (void)FcConfigSubstitute(NULL, want, FcMatchPattern);
        FcDefaultSubstitute(want);
        FcResult how = FcResultNoMatch;
        font = FcFontMatch(NULL, want, &how);
    }
    bool has = font && FcCharSetCount(set) > 0u && holds(font, set);
    if (font) FcPatternDestroy(font);
    if (set) FcCharSetDestroy(set);
    if (want) FcPatternDestroy(want);
    return has ? 1 : 0;
}

// The system's monospace font. A run is laid into cells of one width, which Arabic in such a font fills as it should.
static FcPattern *even_font(void) {
    static FcPattern *font;
    static bool asked;
    if (asked || !FcInit()) return font;
    asked = true;
    FcPattern *want = FcPatternBuild(NULL, FC_FAMILY, FcTypeString, (const FcChar8 *)"monospace", FC_SCALABLE, FcTypeBool, FcTrue, (char *)NULL);
    if (!want) return NULL;
    (void)FcConfigSubstitute(NULL, want, FcMatchPattern);
    FcDefaultSubstitute(want);
    FcResult how = FcResultNoMatch;
    font = FcFontMatch(NULL, want, &how);
    FcPatternDestroy(want);
    FcBool scales = FcFalse;
    if (font && (FcPatternGetBool(font, FC_SCALABLE, 0, &scales) != FcResultMatch || !scales)) {
        FcPatternDestroy(font);
        font = NULL;
    }
    return font;
}

// The font of the last run, kept because a name's letters mostly come from one. One thread.
static FT_Library library;
static FcPattern *kept;
static FT_Face face;

static bool open_font(const FcCharSet *letters) {
    FcPattern *font = even_font();
    bool even = font && holds(font, letters);
    if (kept && (even ? kept == font : holds(kept, letters))) return true;
    if (even) FcPatternReference(font);
    else font = match(letters);
    if (!font) return false;
    FcChar8 *file = NULL;
    int index = 0;
    FT_Face opened = NULL;
    (void)FcPatternGetInteger(font, FC_INDEX, 0, &index);
    if (FcPatternGetString(font, FC_FILE, 0, &file) != FcResultMatch || (!library && FT_Init_FreeType(&library) != 0) ||
        FT_New_Face(library, (const char *)file, index, &opened) != 0) {
        FcPatternDestroy(font);
        return false;
    }
    if (face) FT_Done_Face(face);
    if (kept) FcPatternDestroy(kept);
    face = opened;
    kept = font;
    return true;
}

// Adds a glyph's coverage to the mask, its top left corner at (x, y). Glyphs that touch are one shape, so the darker wins.
static void add(const FT_Bitmap *from, int x, int y, uint8_t *mask, uint32_t w, uint32_t h) {
    if (from->pixel_mode != FT_PIXEL_MODE_GRAY) return;
    for (int r = 0; r < (int)from->rows; r++) {
        if (y + r < 0 || y + r >= (int)h) continue;
        const uint8_t *row = from->buffer + (ptrdiff_t)r * from->pitch;
        uint8_t *to = mask + (size_t)(y + r) * w;
        for (int c = 0; c < (int)from->width; c++) {
            if (x + c >= 0 && x + c < (int)w && row[c] > to[x + c]) to[x + c] = row[c];
        }
    }
}

int32_t tilth_desk_words(const uint8_t *text, size_t len, uint32_t em, uint32_t x, uint32_t base, uint8_t *mask, size_t cap, uint32_t w, uint32_t h,
                         double *width) {
    *width = 0.0;
    if (len == 0u || len > 4096u || em == 0u || em > 512u || (uint64_t)w * h > cap || !FcInit()) return 0;
    FcCharSet *letters = letters_of(text, len);
    bool found = letters && open_font(letters);
    if (letters) FcCharSetDestroy(letters);
    if (!found || FT_Set_Pixel_Sizes(face, 0, em) != 0) return 0;
    hb_font_t *font = hb_ft_font_create_referenced(face);
    hb_buffer_t *run = hb_buffer_create();
    if (font) hb_ft_font_set_load_flags(font, FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP);
    int32_t done = 0;
    if (font && hb_buffer_allocation_successful(run)) {
        hb_buffer_add_utf8(run, (const char *)text, (int)len, 0, (int)len);
        hb_buffer_guess_segment_properties(run);
        hb_shape(font, run, NULL, 0);
        unsigned n = 0;
        const hb_glyph_info_t *glyphs = hb_buffer_get_glyph_infos(run, &n);
        const hb_glyph_position_t *at = hb_buffer_get_glyph_positions(run, &n);
        // In 64ths of a pixel, x from the left and y downward.
        int64_t pen = (int64_t)x * 64, line = (int64_t)base * 64;
        done = 1;
        for (unsigned i = 0; i < n; i++) {
            int64_t gx = pen + at[i].x_offset, gy = line - at[i].y_offset;
            FT_Vector part = { gx & 63, -(gy & 63) };
            FT_Set_Transform(face, NULL, &part);
            if (FT_Load_Glyph(face, glyphs[i].codepoint, FT_LOAD_NO_HINTING | FT_LOAD_NO_BITMAP) == 0 &&
                FT_Render_Glyph(face->glyph, FT_RENDER_MODE_NORMAL) == 0)
                add(&face->glyph->bitmap, (int)(gx >> 6) + face->glyph->bitmap_left, (int)(gy >> 6) - face->glyph->bitmap_top, mask, w, h);
            pen += at[i].x_advance;
            line -= at[i].y_advance;
        }
        FT_Set_Transform(face, NULL, NULL);
        *width = (double)(pen - (int64_t)x * 64) / 64.0;
    }
    hb_buffer_destroy(run);
    if (font) hb_font_destroy(font);
    return done;
}

#else

uint64_t tilth_desk_family(const uint8_t *letters, size_t len, uint8_t *out, size_t room) {
    (void)letters, (void)len, (void)out, (void)room;
    return 0;
}

int32_t tilth_desk_heavy(const uint8_t *family, size_t family_len, const uint8_t *letters, size_t letters_len) {
    (void)family, (void)family_len, (void)letters, (void)letters_len;
    return 0;
}

int32_t tilth_desk_words(const uint8_t *text, size_t len, uint32_t em, uint32_t x, uint32_t base, uint8_t *mask, size_t cap, uint32_t w, uint32_t h,
                         double *width) {
    (void)text, (void)len, (void)em, (void)x, (void)base, (void)mask, (void)cap, (void)w, (void)h;
    *width = 0.0;
    return 0;
}

#endif
