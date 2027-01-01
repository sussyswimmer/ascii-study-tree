// Names in letters that Tilth's own typefaces lack, drawn by Windows into a mask: GDI picks no font by itself here, so the first of Windows's own
// that holds every letter is taken, and Uniscribe joins, stacks and orders them as they are written.
#include <windows.h>
#include <usp10.h>

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "desk.h"

enum { LONGEST = 400, EM_MOST = 512 };

// The plain sans of each script, as Windows comes with them. Japanese kana and Korean go before Chinese, whose fonts hold some of both.
static const wchar_t *const KANA[] = {L"Yu Gothic UI", L"Yu Gothic", L"Meiryo UI", L"Meiryo", L"MS UI Gothic", L"MS Gothic"};
static const wchar_t *const PLAIN[] = {
    L"Segoe UI", L"Malgun Gothic", L"Microsoft YaHei UI", L"Microsoft YaHei", L"Microsoft JhengHei UI", L"Microsoft JhengHei",
    L"Yu Gothic UI", L"Nirmala UI", L"Leelawadee UI", L"Myanmar Text", L"Ebrima", L"Gadugi", L"Microsoft Himalaya", L"Mongolian Baiti",
    L"Microsoft Yi Baiti", L"Microsoft Tai Le", L"Microsoft New Tai Lue", L"Microsoft PhagsPa", L"MV Boli", L"Sylfaen", L"Javanese Text",
    L"Estrangelo Edessa", L"Segoe UI Historic", L"Segoe UI Symbol", L"SimSun", L"MingLiU", L"Arial Unicode MS", L"Arial", L"Tahoma",
};
enum { KANAS = sizeof KANA / sizeof *KANA, PLAINS = sizeof PLAIN / sizeof *PLAIN };

// Letters that are never seen: what joins or parts others, turns the line's direction or picks a letter's form. No font needs to hold them.
static bool unseen(wchar_t c) {
    return (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || (c >= 0xfe00 && c <= 0xfe0f) ||
           c == 0x061c || c == 0xfeff;
}

static bool is_kana(wchar_t c) { return (c >= 0x3040 && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff) || (c >= 0xff66 && c <= 0xff9f); }

static int CALLBACK is_there(const LOGFONTW *f, const TEXTMETRICW *m, DWORD type, LPARAM found) {
    (void)f, (void)m, (void)type;
    *(bool *)found = true;
    return 0;
}

// The font chosen into `dc` if it is installed and holds every letter, with what was there before in `*was`.
static HFONT taken(HDC dc, const wchar_t *family, int em, const wchar_t *text, int n, HGDIOBJ *was) {
    LOGFONTW f = {.lfHeight = -em, .lfWeight = FW_NORMAL, .lfCharSet = DEFAULT_CHARSET, .lfOutPrecision = OUT_TT_ONLY_PRECIS, .lfQuality = ANTIALIASED_QUALITY};
    wcsncpy(f.lfFaceName, family, LF_FACESIZE - 1);
    bool there = false;
    EnumFontFamiliesExW(dc, &f, is_there, (LPARAM)&there, 0);
    if (!there) return NULL;
    HFONT font = CreateFontIndirectW(&f);
    if (!font) return NULL;
    *was = SelectObject(dc, font);
    WORD glyphs[LONGEST];
    bool all = GetGlyphIndicesW(dc, text, n, glyphs, GGI_MARK_NONEXISTING_GLYPHS) == (DWORD)n;
    for (int i = 0; all && i < n; i++) all = glyphs[i] != 0xffff || unseen(text[i]);
    if (all) return font;
    SelectObject(dc, *was);
    DeleteObject(font);
    return NULL;
}

static HFONT font_for(HDC dc, int em, const wchar_t *text, int n, HGDIOBJ *was) {
    bool kana = false;
    for (int i = 0; i < n; i++) kana |= is_kana(text[i]);
    HFONT font = NULL;
    for (int i = 0; kana && !font && i < KANAS; i++) font = taken(dc, KANA[i], em, text, n, was);
    for (int i = 0; !font && i < PLAINS; i++) font = taken(dc, PLAIN[i], em, text, n, was);
    return font;
}

// The window's own text finds such letters by itself on Windows.
uint64_t tilth_desk_family(const uint8_t *letters, size_t letters_len, uint8_t *out, size_t out_cap) {
    (void)letters, (void)letters_len, (void)out, (void)out_cap;
    return 0;
}

int32_t tilth_desk_heavy(const uint8_t *family, size_t family_len, const uint8_t *letters, size_t letters_len) {
    (void)family, (void)family_len, (void)letters, (void)letters_len;
    return 0;
}

// Sets the run into `dc` with its pen's start at (x, base), or only measures it when there is no `bits`.
static int32_t set_run(HDC dc, const wchar_t *text, int n, int em, int x, int base, bool draw, double *width) {
    HGDIOBJ was = NULL;
    HFONT font = font_for(dc, em, text, n, &was);
    if (!font) return 0;
    int32_t done = 0;
    SCRIPT_STRING_ANALYSIS run = NULL;
    if (SUCCEEDED(ScriptStringAnalyse(dc, text, n, n * 3 / 2 + 16, -1, SSA_GLYPHS, 0, NULL, NULL, NULL, NULL, NULL, &run))) {
        const SIZE *size = ScriptString_pSize(run);
        TEXTMETRICW m;
        if (size && GetTextMetricsW(dc, &m)) {
            *width = size->cx;
            done = 1;
            if (draw) done = SUCCEEDED(ScriptStringOut(run, x, base - m.tmAscent, 0, NULL, 0, 0, FALSE)) ? 1 : 0;
        }
        ScriptStringFree(&run);
    }
    SelectObject(dc, was);
    DeleteObject(font);
    return done;
}

int32_t tilth_desk_words(const uint8_t *text, size_t len, uint32_t em, uint32_t x, uint32_t base, uint8_t *mask, size_t cap, uint32_t w, uint32_t h,
                         double *width) {
    *width = 0;
    wchar_t said[LONGEST];
    if (len == 0 || len > LONGEST * 4 || em == 0 || em > EM_MOST || w > 16384 || h > 4096 || (uint64_t)w * h > cap) return 0;
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, said, LONGEST);
    if (n <= 0) return 0;
    // A letter past the first 65,536 is not one that GDI can look up: the window draws those itself.
    for (int i = 0; i < n; i++)
        if (said[i] >= 0xd800 && said[i] <= 0xdfff) return 0;
    HDC dc = CreateCompatibleDC(NULL);
    if (!dc) return 0;
    int32_t done = 0;
    if (w == 0 || h == 0) {
        done = set_run(dc, said, n, (int)em, 0, 0, false, width);
    } else {
        BITMAPINFO info = {.bmiHeader = {.biSize = sizeof(BITMAPINFOHEADER), .biWidth = (LONG)w, .biHeight = -(LONG)h, .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB}};
        void *bits = NULL;
        HBITMAP sheet = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &bits, NULL, 0);
        if (sheet && bits) {
            HGDIOBJ was = SelectObject(dc, sheet);
            memset(bits, 0, (size_t)w * h * 4);
            SetBkMode(dc, TRANSPARENT);
            SetTextColor(dc, RGB(255, 255, 255));
            done = set_run(dc, said, n, (int)em, (int)x, (int)base, true, width);
            GdiFlush();
            // White on black in greys: any one of its colours is the coverage.
            for (size_t i = 0; done && i < (size_t)w * h; i++) mask[i] = ((const uint8_t *)bits)[i * 4 + 1];
            SelectObject(dc, was);
        }
        if (sheet) DeleteObject(sheet);
    }
    DeleteDC(dc);
    return done;
}
