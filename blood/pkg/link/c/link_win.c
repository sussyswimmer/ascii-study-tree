#include "link.h"

#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>
#include <sddl.h>

enum { PART = 4096 };

// One side of a pipe. Reading and writing each have a request of their own under way, so neither waits for the other.
struct end {
    HANDLE pipe;
    OVERLAPPED coming, going;
    bool reading, writing, over;
    DWORD have, at;
    uint8_t in[PART], out[PART];
};

// The ear: the pipe that the next caller gets, made before the one in front of it is used, so there is always one to call.
struct ear {
    struct end *next;
    bool waiting;
    PSECURITY_DESCRIPTOR who;
    wchar_t name[];
};

static int64_t failed(DWORD why) { return -(int64_t)(why ? why : ERROR_GEN_FAILURE); }

static wchar_t *wide(const uint8_t *text, size_t len) {
    int n = len ? MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, NULL, 0) : 0;
    wchar_t *out = calloc((size_t)n + 1, sizeof *out);
    if (out && n) MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, out, n);
    return out;
}

static struct end *make_end(void) {
    struct end *e = calloc(1, sizeof *e);
    if (!e) return NULL;
    e->pipe = INVALID_HANDLE_VALUE;
    e->coming.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    e->going.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    return e;
}

static void drop(struct end *e) {
    DWORD n;
    if (e->pipe != INVALID_HANDLE_VALUE) {
        // What is on its way gets a moment to arrive. What has arrived stays readable after the handle is closed.
        if (e->writing) WaitForSingleObject(e->going.hEvent, 200);
        if (e->reading || e->writing) {
            CancelIoEx(e->pipe, NULL);
            if (e->reading) GetOverlappedResult(e->pipe, &e->coming, &n, TRUE);
            if (e->writing) GetOverlappedResult(e->pipe, &e->going, &n, TRUE);
        }
        CloseHandle(e->pipe);
    }
    if (e->coming.hEvent) CloseHandle(e->coming.hEvent);
    if (e->going.hEvent) CloseHandle(e->going.hEvent);
    free(e);
}

// Everything for this user and for the system, nothing for anybody else.
static PSECURITY_DESCRIPTOR mine_alone(void) {
    HANDLE token;
    union {
        TOKEN_USER user;
        uint8_t room[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } who;
    DWORD n;
    PSECURITY_DESCRIPTOR out = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
    wchar_t *sid;
    if (GetTokenInformation(token, TokenUser, &who, sizeof who, &n) && ConvertSidToStringSidW(who.user.User.Sid, &sid)) {
        wchar_t rule[256] = L"D:P(A;;GA;;;SY)(A;;GA;;;";
        if (wcslen(rule) + wcslen(sid) + 2 < 256) {
            wcscat(rule, sid);
            wcscat(rule, L")");
            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(rule, SDDL_REVISION_1, &out, NULL)) out = NULL;
        }
        LocalFree(sid);
    }
    CloseHandle(token);
    return out;
}

// Makes the pipe the next caller gets and waits for that caller. Gives 0, or why not.
static DWORD open_next(struct ear *ear, bool first) {
    struct end *e = make_end();
    if (!e) return ERROR_NOT_ENOUGH_MEMORY;
    SECURITY_ATTRIBUTES rights = {.nLength = sizeof rights, .lpSecurityDescriptor = ear->who};
    e->pipe = CreateNamedPipeW(ear->name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
                               PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, 65536, 65536, 0, &rights);
    if (e->pipe == INVALID_HANDLE_VALUE) {
        DWORD why = GetLastError();
        drop(e);
        return why ? why : ERROR_GEN_FAILURE;
    }
    ear->next = e;
    return 0;
}

// Lets the next pipe take a caller. Says whether one is there already; `why` is 0 unless it cannot.
static bool await(struct ear *ear, DWORD *why) {
    struct end *e = ear->next;
    *why = 0;
    ResetEvent(e->coming.hEvent);
    if (ConnectNamedPipe(e->pipe, &e->coming)) return true;
    DWORD said = GetLastError();
    if (said == ERROR_PIPE_CONNECTED) return true;
    if (said == ERROR_IO_PENDING) ear->waiting = true;
    else *why = said;
    return false;
}

int64_t tilth_link_listen(const uint8_t *name, size_t len) {
    wchar_t *text = wide(name, len);
    if (!text) return failed(ERROR_NOT_ENOUGH_MEMORY);
    size_t size = (wcslen(text) + 1) * sizeof *text;
    struct ear *ear = calloc(1, sizeof *ear + size);
    if (ear) memcpy(ear->name, text, size);
    free(text);
    if (!ear) return failed(ERROR_NOT_ENOUGH_MEMORY);
    ear->who = mine_alone();
    DWORD why = ear->who ? open_next(ear, true) : ERROR_ACCESS_DENIED;
    if (why) {
        if (ear->who) LocalFree(ear->who);
        free(ear);
        return failed(why);
    }
    return (int64_t)(intptr_t)ear;
}

int64_t tilth_link_accept(int64_t handle) {
    struct ear *ear = (struct ear *)(intptr_t)handle;
    DWORD why = 0, n;
    bool here = false;
    if (!ear->next && (why = open_next(ear, false))) return failed(why);
    if (ear->waiting) {
        if (GetOverlappedResult(ear->next->pipe, &ear->next->coming, &n, FALSE)) here = true;
        else if (GetLastError() == ERROR_IO_INCOMPLETE) return 0;
        else why = GetLastError();
        ear->waiting = false;
    } else here = await(ear, &why);
    if (why) {
        DisconnectNamedPipe(ear->next->pipe);
        // A caller that had gone again before it was heard is nothing to tell of. The pipe listens again at once.
        if (why != ERROR_NO_DATA) return failed(why);
        (void)await(ear, &why);
        return 0;
    }
    if (!here) return 0;
    struct end *caller = ear->next;
    ear->next = NULL;
    why = open_next(ear, false);
    if (why) {
        drop(caller);
        return failed(why);
    }
    // At once, so that there is somebody to call while this one is listened to.
    // What it says now it says again to the next one who asks.
    (void)await(ear, &why);
    return (int64_t)(intptr_t)caller;
}

void tilth_link_deafen(int64_t handle) {
    struct ear *ear = (struct ear *)(intptr_t)handle;
    if (ear->next) {
        ear->next->reading = ear->waiting;
        drop(ear->next);
    }
    LocalFree(ear->who);
    free(ear);
}

int64_t tilth_link_connect(const uint8_t *name, size_t len) {
    wchar_t *text = wide(name, len);
    struct end *e = make_end();
    DWORD why = text && e ? 0 : ERROR_NOT_ENOUGH_MEMORY;
    for (int tries = 0; !why; tries++) {
        // Whoever holds the pipe may learn who called, and may not act as them.
        e->pipe = CreateFileW(text, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
        if (e->pipe != INVALID_HANDLE_VALUE) break;
        DWORD said = GetLastError();
        // Between one browser and the next there may be nobody for a moment.
        if (said == ERROR_PIPE_BUSY && tries < 20) Sleep(50);
        else why = said ? said : ERROR_GEN_FAILURE;
    }
    free(text);
    if (why) {
        if (e) drop(e);
        return failed(why);
    }
    return (int64_t)(intptr_t)e;
}

// Asks for the next bytes, unless there are some or they were asked for.
static void ask(struct end *e) {
    if (e->over || e->reading || e->at < e->have) return;
    e->at = e->have = 0;
    ResetEvent(e->coming.hEvent);
    if (ReadFile(e->pipe, e->in, PART, NULL, &e->coming) || GetLastError() == ERROR_IO_PENDING) e->reading = true;
    else e->over = true;
}

int64_t tilth_link_read(int64_t handle, uint8_t *into, size_t room) {
    struct end *e = (struct end *)(intptr_t)handle;
    while (e->at == e->have) {
        ask(e);
        if (e->over) return -1;
        DWORD n;
        if (!GetOverlappedResult(e->pipe, &e->coming, &n, FALSE)) {
            if (GetLastError() == ERROR_IO_INCOMPLETE) return 0;
            e->reading = false;
            e->over = true;
            return -1;
        }
        e->reading = false;
        e->have = n;
    }
    size_t n = e->have - e->at;
    if (n > room) n = room;
    memcpy(into, e->in + e->at, n);
    e->at += (DWORD)n;
    return (int64_t)n;
}

int64_t tilth_link_write(int64_t handle, const uint8_t *bytes, size_t len) {
    struct end *e = (struct end *)(intptr_t)handle;
    DWORD n;
    if (e->writing) {
        if (!GetOverlappedResult(e->pipe, &e->going, &n, FALSE)) {
            if (GetLastError() == ERROR_IO_INCOMPLETE) return 0;
            e->writing = false;
            return -1;
        }
        e->writing = false;
    }
    if (len == 0) return 0;
    if (len > PART) len = PART;
    memcpy(e->out, bytes, len);
    ResetEvent(e->going.hEvent);
    if (!WriteFile(e->pipe, e->out, (DWORD)len, NULL, &e->going) && GetLastError() != ERROR_IO_PENDING) return -1;
    e->writing = true;
    return (int64_t)len;
}

void tilth_link_close(int64_t end) { drop((struct end *)(intptr_t)end); }

// Standard input can only be read by waiting for it, so a thread does that, one part at a time: it reads when `room` is set, and sets `ready` when there is something
// to take or it is over.
static struct {
    HANDLE ready, room;
    DWORD have, at;
    bool over;
    uint8_t bytes[PART];
} input;

static DWORD WINAPI read_input(void *unused) {
    (void)unused;
    HANDLE from = GetStdHandle(STD_INPUT_HANDLE);
    for (;;) {
        WaitForSingleObject(input.room, INFINITE);
        DWORD n = 0;
        bool good = ReadFile(from, input.bytes, PART, &n, NULL) || GetLastError() == ERROR_MORE_DATA;
        input.at = 0;
        input.have = good ? n : 0;
        input.over = !good || n == 0;
        SetEvent(input.ready);
        if (input.over) return 0;
    }
}

static bool start_input(void) {
    if (input.ready) return true;
    input.ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    input.room = CreateEventW(NULL, FALSE, TRUE, NULL);
    HANDLE thread = input.ready && input.room ? CreateThread(NULL, 0, read_input, NULL, 0, NULL) : NULL;
    if (!thread) {
        input.over = true;
        return false;
    }
    CloseHandle(thread);
    return true;
}

int32_t tilth_link_wait(int64_t handle, int32_t writing) {
    struct end *e = (struct end *)(intptr_t)handle;
    ask(e);
    if (!start_input() || e->over || e->at < e->have) return 3;
    HANDLE on[3] = {input.ready, e->coming.hEvent, e->going.hEvent};
    if (writing && !e->writing) return 4;
    WaitForMultipleObjects(writing ? 3 : 2, on, FALSE, INFINITE);
    int32_t what = 0;
    if (WaitForSingleObject(on[0], 0) == WAIT_OBJECT_0) what |= 1;
    if (WaitForSingleObject(on[1], 0) == WAIT_OBJECT_0) what |= 2;
    if (writing && WaitForSingleObject(on[2], 0) == WAIT_OBJECT_0) what |= 4;
    return what;
}

int64_t tilth_link_input(uint8_t *into, size_t room) {
    if (!start_input()) return -1;
    if (WaitForSingleObject(input.ready, 0) != WAIT_OBJECT_0) return 0;
    if (input.over) return -1;
    size_t n = input.have - input.at;
    if (n > room) n = room;
    memcpy(into, input.bytes + input.at, n);
    input.at += (DWORD)n;
    if (input.at == input.have) {
        ResetEvent(input.ready);
        SetEvent(input.room);
    }
    return (int64_t)n;
}

int64_t tilth_link_parent(void) { return 0; }

int64_t tilth_link_register(const uint8_t *key, size_t key_len, const uint8_t *value, size_t value_len) {
    wchar_t *at = wide(key, key_len), *text = wide(value, value_len);
    LSTATUS said = at && text ? RegSetKeyValueW(HKEY_CURRENT_USER, at, NULL, REG_SZ, text, (DWORD)((wcslen(text) + 1) * sizeof *text)) : ERROR_NOT_ENOUGH_MEMORY;
    free(at);
    free(text);
    return said ? failed((DWORD)said) : 0;
}

int64_t tilth_link_registered(const uint8_t *key, size_t key_len, uint8_t *out, size_t room) {
    wchar_t *at = wide(key, key_len), text[1024];
    DWORD size = sizeof text;
    LSTATUS said = at ? RegGetValueW(HKEY_CURRENT_USER, at, NULL, RRF_RT_REG_SZ, NULL, text, &size) : ERROR_NOT_ENOUGH_MEMORY;
    free(at);
    if (said) return failed((DWORD)said);
    int len = (int)wcslen(text);
    int n = len ? WideCharToMultiByte(CP_UTF8, 0, text, len, NULL, 0, NULL, NULL) : 0;
    if (n && (size_t)n <= room) WideCharToMultiByte(CP_UTF8, 0, text, len, (char *)out, n, NULL, NULL);
    return n;
}
