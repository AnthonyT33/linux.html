/* Native harness for userland/tok.h (issue #54), built and run by tests/sh.test.mjs under ASan and UBSan.
 *
 * Each argument is one input line. The harness puts it in a malloc of exactly strlen+1 bytes, so any read or write one
 * byte past the string's NUL is a sanitizer report, and splits it with tok until tok returns 0. Before every call it
 * fills an av of exactly LINE/2+1 slots with a non-NULL sentinel, so a missing terminator or a write one slot too far is
 * seen. It prints, for each input, one line per command and then a line "END":
 *   C<hex of word 1> <hex of word 2> ...
 * where a word is printed as "h" and the hex of its bytes, so an empty word is the text "h" and a command with no words
 * is the bare "C". Hex keeps every byte (blanks, ';', newlines) unambiguous. Any contract failure prints a reason on
 * stderr and exits 1. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tok.h"

#define SENTINEL ((char *)0x1)

static void fail(const char *why, const char *input)
{
    fprintf(stderr, "tok contract broken: %s (input \"%s\")\n", why, input);
    exit(1);
}

int main(int argc, char **argv)
{
    for (int a = 1; a < argc; a++) {
        size_t len = strlen(argv[a]);
        char *buf = malloc(len + 1);
        char **av = malloc((LINE / 2 + 1) * sizeof *av);
        memcpy(buf, argv[a], len + 1);
        char *s = buf;
        for (int calls = 0; s; calls++) {
            if (calls >= LINE)
                fail("more than LINE calls before tok returned 0", argv[a]);
            for (int i = 0; i < LINE / 2 + 1; i++)
                av[i] = SENTINEL;
            char *next = tok(s, av);
            if (next && (next < buf || next > buf + len))
                fail("the returned pointer is outside the string", argv[a]);
            putchar('C');
            for (int n = 0;; n++) {
                if (n >= LINE / 2 + 1 || av[n] == SENTINEL)
                    fail("av is not terminated by a 0 after the last word", argv[a]);
                if (av[n] == 0)
                    break;
                if (av[n] < buf || av[n] > buf + len)
                    fail("a word pointer is outside the string", argv[a]);
                printf("%sh", n ? " " : "");
                for (char *c = av[n]; *c; c++)
                    printf("%02x", (unsigned char)*c);
            }
            putchar('\n');
            s = next;
        }
        puts("END");
        free(buf);
        free(av);
    }
    return 0;
}
