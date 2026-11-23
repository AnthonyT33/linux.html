/* Native harness for userland/tok.h (issues #54, #56), built and run by tests/sh.test.mjs under ASan and UBSan.
 *
 * Each argument is one input line. The harness puts it in a malloc of exactly strlen+1 bytes, so any read or write one
 * byte past the string's NUL is a sanitizer report, and splits it with tok until tok returns 0. Before every call it
 * fills an av of exactly LINE/2+1 slots and an rv of exactly 2*LINE-1 slots with a non-NULL sentinel, so a missing
 * terminator or a write one slot too far is seen. It prints, for each stage of each input, three lines, and then a line
 * "END" after the input's last stage:
 *   C<hex of word 1> <hex of word 2> ...
 *   R<op>:<hex of target 1> <op>:<hex of target 2> ...
 *   S<separator>
 * where a word or a target is printed as "h" and the hex of its bytes, so an empty one is the text "h", and a stage with no
 * words (or no redirections) is the bare "C" (or "R"). The separator is "|", ";" or "-" for 0, the string's end. Hex keeps
 * every byte (blanks, operators, newlines) unambiguous. Any contract failure prints a reason on stderr and exits 1. */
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

static void hex(const char *c)
{
    putchar('h');
    for (; *c; c++)
        printf("%02x", (unsigned char)*c);
}

int main(int argc, char **argv)
{
    for (int a = 1; a < argc; a++) {
        size_t len = strlen(argv[a]);
        char *buf = malloc(len + 1);
        char **av = malloc((LINE / 2 + 1) * sizeof *av);
        char **rv = malloc((2 * LINE - 1) * sizeof *rv);
        memcpy(buf, argv[a], len + 1);
        char *s = buf;
        for (int calls = 0, sep = -1; sep; calls++) {
            if (calls >= LINE)
                fail("more than LINE calls before tok returned 0", argv[a]);
            for (int i = 0; i < LINE / 2 + 1; i++)
                av[i] = SENTINEL;
            for (int i = 0; i < 2 * LINE - 1; i++)
                rv[i] = SENTINEL;
            sep = tok(&s, av, rv);
            if (sep != 0 && sep != '|' && sep != ';')
                fail("tok returned something other than 0, '|' or ';'", argv[a]);
            if (sep && (s < buf || s > buf + len))
                fail("*s is outside the string after a separator", argv[a]);
            putchar('C');
            for (int n = 0;; n++) {
                if (n >= LINE / 2 + 1 || av[n] == SENTINEL)
                    fail("av is not terminated by a 0 after the last word", argv[a]);
                if (av[n] == 0)
                    break;
                if (av[n] < buf || av[n] > buf + len)
                    fail("a word pointer is outside the string", argv[a]);
                if (n)
                    putchar(' ');
                hex(av[n]);
            }
            fputs("\nR", stdout);
            for (int n = 0;; n += 2) {
                if (n >= 2 * LINE - 1 || rv[n] == SENTINEL)
                    fail("rv is not terminated by a 0 after the last pair", argv[a]);
                if (rv[n] == 0)
                    break;
                if (n + 1 >= 2 * LINE - 1 || rv[n + 1] == SENTINEL)
                    fail("a redirection has no target slot", argv[a]);
                if (rv[n + 1] == 0)
                    fail("a redirection target is NULL", argv[a]);
                if (strcmp(rv[n], "<") && strcmp(rv[n], ">") && strcmp(rv[n], ">>"))
                    fail("a redirection op is not \"<\", \">\" or \">>\"", argv[a]);
                if (rv[n + 1] < buf || rv[n + 1] > buf + len)
                    fail("a redirection target pointer is outside the string", argv[a]);
                if (n)
                    putchar(' ');
                printf("%s:", rv[n]);
                hex(rv[n + 1]);
            }
            printf("\nS%c\n", sep ? sep : '-');
        }
        puts("END");
        free(buf);
        free(av);
        free(rv);
    }
    return 0;
}
