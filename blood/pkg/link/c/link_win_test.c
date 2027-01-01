// Checks link_win.c on Windows or under Wine. No package builds this file. To run it:
//   x86_64-w64-mingw32-gcc -std=c2x -Wall -Wextra -o <somewhere>/link_win_test.exe pkg/link/c/link_win_test.c pkg/link/c/link_win.c -ladvapi32
//   wine <somewhere>/link_win_test.exe
#include "link.h"

#include <stdio.h>
#include <string.h>
#include <windows.h>

static int checks, failed;
#define CHECK(that) (checks++, (that) ? (void)0 : (void)(failed++, printf("line %d: %s\n", __LINE__, #that)))

static const char NAME[] = "\\\\.\\pipe\\tilth-link-test";
#define PIPE (const uint8_t *)NAME, sizeof NAME - 1

// A browser that called and had gone again before it was heard is nothing to tell of: linkpipe.rs drops it in silence and takes the next one.
static void one_that_had_gone(void) {
    int64_t ear = tilth_link_listen(PIPE);
    CHECK(ear > 0);
    int64_t gone = tilth_link_connect(PIPE);
    CHECK(gone > 0);
    tilth_link_close(gone);
    CHECK(tilth_link_accept(ear) == 0);

    int64_t next = tilth_link_connect(PIPE), heard = 0;
    CHECK(next > 0);
    for (int i = 0; next > 0 && i < 500 && heard == 0; i++) {
        heard = tilth_link_accept(ear);
        Sleep(2);
    }
    CHECK(heard > 0);
    if (heard > 0) tilth_link_close(heard);
    if (next > 0) tilth_link_close(next);
    tilth_link_deafen(ear);
}

int main(void) {
    one_that_had_gone();
    printf("%d checks, %d failed\n", checks, failed);
    return failed != 0;
}
