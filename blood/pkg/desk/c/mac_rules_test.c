// Checks mac_rules.h. No package builds this file. To run it:
//   cc -std=c11 -Wall -Wextra -o <somewhere>/mac_rules_test pkg/desk/c/mac_rules_test.c && <somewhere>/mac_rules_test
#include "mac_rules.h"

#include <math.h>
#include <stdio.h>

static int checks, failed;
#define CHECK(that) (checks++, (that) ? (void)0 : (void)(failed++, printf("line %d: %s\n", __LINE__, #that)))

static const MacRect FULL = { 0, 0, 1440, 900 };

static MacSeen win(int64_t id, int64_t pid, const char *owner, bool titled, int64_t level, MacRect at) {
    MacSeen w = { .id = id, .pid = pid, .level = level, .titled = titled, .at = at };
    snprintf(w.owner, sizeof w.owner, "%s", owner);
    return w;
}

static bool same(MacRect a, MacRect b) { return a.x == b.x && a.y == b.y && a.w == b.w && a.h == b.h; }

// The id of the window that has the title, 0 for none, -1 when there is no window.
static int64_t titled(const MacSeen *w, size_t n, int64_t pid, MacRect *at) {
    MacRect place = { 0 };
    ptrdiff_t title;
    if (!mac_working_window(w, n, pid, &place, &title)) return -1;
    if (at) *at = place;
    return title < 0 ? 0 : w[title].id;
}
#define COUNT(list) (sizeof(list) / sizeof *(list))

// The link lock and the overlay look several times a second and want no title: the app is not asked
// (tracker::front reads none there either), so a stuck one costs nothing and no refusal is counted.
static void titles_asked(void) {
    CHECK(mac_asks_title(false, 16384u));
    CHECK(!mac_asks_title(false, 0u));
    CHECK(!mac_asks_title(true, 16384u));
}

static void sessions(void) {
    CHECK(!mac_session_away(MAC_UNSAID, MAC_UNSAID));
    CHECK(!mac_session_away(MAC_UNSAID, MAC_YES));
    CHECK(!mac_session_away(MAC_NO, MAC_YES));
    CHECK(mac_session_away(MAC_YES, MAC_YES));
    CHECK(mac_session_away(MAC_UNSAID, MAC_NO));
}

static void savers(void) {
    MacSeen page = win(1, 7, "Browser", false, 0, FULL);
    MacSeen with[] = { win(2, 8, "ScreenSaverEngine", false, 1000, FULL), page };
    MacSeen old[] = { win(3, 9, "legacyScreenSaver (Wallpaper)", false, 1000, FULL), page };
    CHECK(!mac_saver_up(&page, 1u));
    CHECK(mac_saver_up(with, 2u));
    CHECK(mac_saver_up(old, 2u));
    // Its picture in System Settings, and Tilth's own overlay at the same level.
    MacSeen none[] = { win(4, 8, "ScreenSaverEngine", false, 0, (MacRect){ 10, 10, 200, 120 }),
                       win(5, 6, "Tilth", false, 1000, FULL), page };
    CHECK(!mac_saver_up(none, 3u));
}

static void under_the_toolbar(void) {
    MacSeen toolbar = win(1, 7, "Browser", false, 0, (MacRect){ 0, 0, 1440, 88 });
    MacSeen other = win(3, 7, "Browser", true, 0, FULL);
    MacSeen windows[] = { toolbar, win(2, 7, "Browser", true, 0, FULL), other };
    CHECK(titled(windows, 3u, 7, NULL) == 2);
    CHECK(titled(windows, 3u, 8, NULL) == -1);
    // The place is the page's too, with the toolbar in sight or waiting above the screen: right over
    // it, or higher by a notch.
    static const double AT[][2] = { { 0, 0 }, { -88, 0 }, { -126, 0 }, { -126, 38 } };
    for (size_t i = 0u; i < COUNT(AT); i++) {
        MacRect at = { 0 };
        MacSeen two[] = { win(1, 7, "Browser", false, 0, (MacRect){ 0, AT[i][0], 1440, 88 }),
                          win(2, 7, "Browser", true, 0, (MacRect){ 0, AT[i][1], 1440, 862 }) };
        CHECK(titled(two, 2u, 7, &at) == 2 && same(at, two[1].at));
    }
    // Two windows that fill screens one above the other: the front one is meant.
    MacRect at = { 0 };
    MacSeen screens[] = { win(1, 7, "Browser", false, 0, (MacRect){ 0, -900, 1440, 900 }), win(2, 7, "Browser", true, 0, FULL) };
    CHECK(titled(screens, 2u, 7, &at) == 0 && same(at, screens[0].at));
    // A titled window elsewhere on the screen is not the one the user is in.
    MacSeen aside[] = { toolbar, win(4, 7, "Browser", true, 0, (MacRect){ 900, 400, 300, 300 }) };
    CHECK(titled(aside, 2u, 7, NULL) == 0);
    // A small one in front is passed over.
    MacSeen tip[] = { win(5, 7, "Browser", false, 101, (MacRect){ 0, 0, 300, 20 }), other };
    CHECK(titled(tip, 2u, 7, NULL) == 3);
    // Without Screen Recording no window has a title here.
    CHECK(titled(&toolbar, 1u, 7, NULL) == 0);
}

static void floating(void) {
    MacSeen windows[] = { win(1, 7, "Browser", true, 3, (MacRect){ 1000, 600, 400, 225 }), win(2, 7, "Browser", true, 0, FULL) };
    MacRect at = { 0 };
    CHECK(titled(windows, 2u, 7, &at) == 2 && same(at, FULL));
    // Nothing but floating windows: the caller keeps what it has.
    CHECK(titled(windows, 1u, 7, NULL) == -1);
    // An ordinary window without a title still says where the user is.
    MacSeen bare = win(3, 7, "Browser", false, 0, FULL);
    CHECK(titled(&bare, 1u, 7, &at) == 0 && at.w == 1440);
}

typedef struct Answers {
    int32_t error[2];
    bool some[2];
    int asked;
} Answers;

static int32_t answer(void *to, MacWindow window, bool *some) {
    Answers *a = to;
    a->asked++;
    *some = a->some[window];
    return a->error[window];
}

static bool asks(int32_t main_error, bool main_some, int32_t error, bool some, MacTitle is, int asked) {
    Answers a = { { main_error, error }, { main_some, some }, 0 };
    return mac_title_among(answer, &a) == is && a.asked == asked;
}

static void titles(void) {
    // A video that floats over the page has the keyboard: the page is what counts.
    CHECK(asks(0, true, 0, true, MAC_TITLED, 1));
    CHECK(asks(0, false, 0, true, MAC_TITLED, 2));
    CHECK(asks(MAC_NO_VALUE, false, 0, true, MAC_TITLED, 2));
    CHECK(asks(-25205, false, 0, true, MAC_TITLED, 2));
    CHECK(asks(-25200, false, 0, true, MAC_TITLED, 2));
    CHECK(asks(MAC_NO_VALUE, false, MAC_NO_VALUE, false, MAC_UNTITLED, 2));
    // Stuck: that is told apart from no title, and there is no second wait.
    CHECK(asks(MAC_CANNOT_COMPLETE, false, 0, true, MAC_STUCK, 1));
    CHECK(asks(MAC_NO_VALUE, false, MAC_CANNOT_COMPLETE, false, MAC_STUCK, 2));
    CHECK(asks(MAC_API_DISABLED, false, 0, true, MAC_REFUSED, 1));
}

static void permission(void) {
    CHECK(mac_allowed(true, 0u, false));
    CHECK(mac_allowed(true, 1u, false));
    CHECK(!mac_allowed(true, 2u, false));
    CHECK(!mac_allowed(true, UINT8_MAX, false));
    CHECK(mac_allowed(true, UINT8_MAX, true));
    CHECK(!mac_allowed(false, 0u, false) && !mac_allowed(false, 0u, true));
    CHECK(!mac_by_app(13000) && !mac_by_app(26007) && !mac_by_app(27002));
    CHECK(mac_by_app(27003) && mac_by_app(28000));
}

static void prompts(void) {
    MacRect size = { 500, 300, 260, 280 };
    MacSeen now[] = { win(9, 30, "UserNotificationCenter", false, 8, size), win(1, 7, "Browser", false, 0, FULL) };
    int64_t before[] = { 1 };
    CHECK(!mac_prompt_showed(before, 1u, now + 1, 1u, 6));
    CHECK(mac_prompt_showed(before, 1u, now, 2u, 6));
    MacSeen not[] = { win(10, 6, "Tilth", false, 0, size), win(11, 88, "Window Server", false, 2147483630, size),
                      win(12, 31, "Clock", false, 25, (MacRect){ 0, 0, 400, 24 }) };
    for (size_t i = 0u; i < COUNT(not); i++) CHECK(!mac_prompt_showed(before, 1u, not+i, 1u, 6));
}

static void idle(void) {
    CHECK(mac_idle_ms(0.0) == 0);
    CHECK(mac_idle_ms(59.5) == 59500);
    CHECK(mac_idle_ms(-1.0) == -1);
    CHECK(mac_idle_ms((double)NAN) == -1);
    CHECK(mac_idle_ms((double)INFINITY) == -1);
}

static void typed(void) {
    uint16_t text[] = { ' ', 0x7f, 0xa9, 0xa0, '\n' };
    size_t n = COUNT(text);
    const uint16_t *rest = mac_trim(text, &n);
    CHECK(n == 1u && rest[0] == 0xa9 && mac_only(rest, n) == 0xa9u);
    n = 2u;
    (void)mac_trim(text, &n);
    CHECK(n == 0u && mac_only(text, n) == 0u);
    uint16_t pair[] = { 0xd83c, 0xdf31 };
    CHECK(mac_only(pair, 2u) == 0x1f331u && mac_only(pair, 1u) == 0u);
    uint16_t two[] = { 'a', 'b' };
    CHECK(mac_only(two, 2u) == 0u);
}

int main(void) {
    titles_asked();
    sessions();
    savers();
    under_the_toolbar();
    floating();
    titles();
    permission();
    prompts();
    idle();
    typed();
    printf("%d checks, %d failed\n", checks, failed);
    return failed != 0;
}
