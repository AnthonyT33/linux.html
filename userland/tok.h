/* tok.h: the shell's tokeniser, which splits a line into stages, words and
 * redirections.
 *
 * A header, not a .c file, because the Makefile builds every .c file in userland/
 * as a program of its own, and sys.h's _start would then be defined twice. It also
 * includes nothing (no sys.h, no libc, no asm), so the host's gcc can compile it
 * natively for tests/tok-check.c under ASan.
 *
 * The rules (POSIX "Shell Command Language" 2.2, 2.7, 2.9.2 and 2.9.3, cut down):
 * - Outside quotes, every byte from 1 to 32 separates words, and `;` and `|` end
 *   a stage; they need no blanks around them, and an empty stage is still one.
 * - Outside quotes, `<`, `>` and `>>` (two adjacent `>`) are redirections: the
 *   next word is their target, not a word of the command. They also end the
 *   word before them. There are no fd numbers: `2>f` is the word 2 and `> f`.
 * - '...' and "..." both keep everything up to the matching quote as it is,
 *   blanks, operators and the other quote included. The quotes themselves go.
 * - Quoted and unquoted parts next to each other are one word, so '' alone is an
 *   empty word. An unterminated quote runs to the end of the string.
 * - No backslash, no `$`, no globbing: the shell has no variables. */
#ifndef TOK_H
#define TOK_H

/* The line buffer's size. A 1023-byte line holds at most 512 words (each takes
 * a byte and a separator), so an av of LINE/2+1 slots holds them and the 0. It
 * holds at most 1023 redirections (each takes a byte) of two pointers each, so
 * an rv of 2*LINE-1 slots holds them and the 0. */
#define LINE 1024

/* Splits the stage that starts at *s in place: removing quotes and operators
 * moves bytes left, so the write pointer d never passes the read pointer s, and
 * each word gets its NUL at d. av gets one pointer per word, then 0; rv gets an
 * (operator, target) pair per redirection, then 0. A target is recorded as d
 * when its operator is read, which is where the next word will start; if the
 * stage ends first, the NUL written at d at the end makes it "". Returns '|' or
 * ';' with *s just past it, or 0 at the end of the string. c is unsigned so
 * UTF-8 bytes (128 to 255) are not blanks on hosts where char is signed. */
static int tok(char **sp, char **av, char **rv)
{
    char *s = *sp, *d = s, q = 0, w = 0, t = 0; /* q: the open quote, or 0; w: inside
                                                    a word; t: the next word is a target */
    for (;; s++) {
        unsigned char c = *s;
        if (!c || (!q && (c <= ' ' || c == ';' || c == '|' || c == '<' || c == '>'))) {
            /* c is already read and d <= s, so this NUL may overwrite it; it ends
             * a word, or makes a pending target "". */
            *d = 0;
            d += w;
            w = 0;
            if (c == '<' || c == '>') {
                /* One literal holds all three: "<" at 0, ">>" at 2 ('>' - '<'),
                 * ">" at 3. */
                char *op = "<\0>>" + (c - '<'); /* bracketed: literal + c would leave the array */
                if (c == '>') {
                    if (s[1] == '>')
                        s++;
                    else
                        op++;
                }
                *rv++ = op;
                *rv++ = d;
                t = 1;
            } else if (c > ' ' || !c) {
                *av = *rv = 0;
                *sp = s + 1;
                return c;
            }
        } else {
            if (!w) {
                if (!t)
                    *av++ = d;
                w = 1, t = 0;
            }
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
