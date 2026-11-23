/* tok.h: the shell's tokeniser, which splits a line into commands and words.
 *
 * A header, not a .c file, because the Makefile builds every .c file in userland/
 * as a program of its own, and sys.h's _start would then be defined twice. It also
 * includes nothing (no sys.h, no libc, no asm), so the host's gcc can compile it
 * natively for tests/tok-check.c under ASan.
 *
 * The rules (POSIX "Shell Command Language" 2.2 and 2.9.3, cut down):
 * - Outside quotes, every byte from 1 to 32 separates words and `;` ends a
 *   command; it needs no blanks around it, and an empty command is still one.
 * - '...' and "..." both keep everything up to the matching quote as it is,
 *   blanks, `;` and the other quote included. The quotes themselves go.
 * - Quoted and unquoted parts next to each other are one word, so '' alone is an
 *   empty word. An unterminated quote runs to the end of the string.
 * - No backslash, no `$`, no globbing: the shell has no variables. */
#ifndef TOK_H
#define TOK_H

/* The line buffer's size. A 1023-byte line holds at most 512 words (each takes
 * a byte and a separator), so an av of LINE/2+1 slots holds them and the 0. */
#define LINE 1024

/* Splits the first command of s in place: removing quotes moves bytes left, so
 * the write pointer d never passes the read pointer s, and each word gets its
 * NUL at d. av gets one pointer per word, then 0. Returns the byte after the
 * `;` that ended the command, or 0 at the end of the string. c is unsigned so
 * UTF-8 bytes (128 to 255) are not blanks on hosts where char is signed. */
static char *tok(char *s, char **av)
{
    char *d = s, q = 0, w = 0; /* q: the open quote, or 0; w: inside a word */
    for (;; s++) {
        unsigned char c = *s;
        if (!c || (!q && (c <= ' ' || c == ';'))) {
            /* c is already read, so this NUL may overwrite the separator. */
            if (w)
                *d++ = 0, w = 0;
            if (!c || c == ';') {
                *av = 0;
                return c ? s + 1 : 0;
            }
        } else {
            if (!w)
                *av++ = d, w = 1;
            if (c == q)
                q = 0;
            else if (!q && (c == '\'' || c == '"'))
                q = c;
            else
                *d++ = c;
        }
    }
}

#endif
