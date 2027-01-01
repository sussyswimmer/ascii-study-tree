// Names in letters that Tilth's own typefaces lack, drawn by Core Text into a mask in the system's own typeface, which finds the font of each script.
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>

#include <math.h>
#include <stdint.h>

#include "desk.h"

// The window's own text finds such letters by itself on a Mac.
uint64_t tilth_desk_family(const uint8_t *letters, size_t letters_len, uint8_t *out, size_t out_cap) {
    (void)letters, (void)letters_len, (void)out, (void)out_cap;
    return 0;
}

int32_t tilth_desk_heavy(const uint8_t *family, size_t family_len, const uint8_t *letters, size_t letters_len) {
    (void)family, (void)family_len, (void)letters, (void)letters_len;
    return 0;
}

// Whether a run has letters of its own. Where no font holds a letter, Core Text draws it from a font of last resort: a box.
static bool has_letters(CTLineRef line) {
    for (id each in (__bridge NSArray *)CTLineGetGlyphRuns(line)) {
        NSDictionary *look = (__bridge NSDictionary *)CTRunGetAttributes((__bridge CTRunRef)each);
        CTFontRef font = (__bridge CTFontRef)look[(__bridge id)kCTFontAttributeName];
        if (!font) return false;
        NSString *name = CFBridgingRelease(CTFontCopyPostScriptName(font));
        if ([name rangeOfString:@"LastResort"].location != NSNotFound) return false;
    }
    return CTLineGetGlyphCount(line) > 0;
}

int32_t tilth_desk_words(const uint8_t *text, size_t len, uint32_t em, uint32_t x, uint32_t base, uint8_t *mask, size_t cap, uint32_t w, uint32_t h,
                         double *width) {
    *width = 0;
    if (len == 0 || len > 1600 || em == 0 || em > 512 || w > 16384 || h > 4096 || (uint64_t)w * h > cap) return 0;
    @autoreleasepool {
        NSString *said = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
        if (!said) return 0;
        CTFontRef font = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, em, NULL);
        if (!font) return 0;
        NSDictionary *look = @{(__bridge id)kCTFontAttributeName: (__bridge id)font, (__bridge id)kCTForegroundColorFromContextAttributeName: @YES};
        NSAttributedString *set = [[NSAttributedString alloc] initWithString:said attributes:look];
        CFRelease(font);
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)set);
        if (!line) return 0;
        int32_t done = 0;
        if (has_letters(line)) {
            *width = CTLineGetTypographicBounds(line, NULL, NULL, NULL);
            done = isfinite(*width) ? 1 : 0;
            if (done && w > 0 && h > 0) {
                CGColorSpaceRef grey = CGColorSpaceCreateDeviceGray();
                CGContextRef sheet = CGBitmapContextCreate(mask, w, h, 8, w, grey, (CGBitmapInfo)kCGImageAlphaNone);
                CGColorSpaceRelease(grey);
                if (sheet) {
                    // White on black, in greys, with no weight added for small text: what is written is the coverage.
                    CGContextSetShouldSmoothFonts(sheet, false);
                    CGContextSetShouldAntialias(sheet, true);
                    CGContextSetGrayFillColor(sheet, 1, 1);
                    CGContextSetTextMatrix(sheet, CGAffineTransformIdentity);
                    CGContextSetTextPosition(sheet, x, (CGFloat)h - base);
                    CTLineDraw(line, sheet);
                    CGContextRelease(sheet);
                } else {
                    done = 0;
                }
            }
        }
        CFRelease(line);
        return done;
    }
}
