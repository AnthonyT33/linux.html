/* ls [dir...]: one name per line for each directory in turn, in the order the
 * kernel gives them (unsorted), with no `dir:` headers. Names that start with
 * `.` are skipped, as ls without -a does: `.`, `..` and dotfiles. No operand
 * lists `.`. A path that cannot be opened, or is not a directory (getdents64
 * gives -ENOTDIR), prints `<path>: failed` and ls goes on; the status is 1 if
 * any failed. No close: exit closes every fd.
 *
 * getdents64 fills the buffer with packed records, as many whole ones as fit:
 * a u64 inode, a u64 offset, the record's length as a u16 at byte 16, a type
 * byte at 18 and the NUL-terminated name from 19. A call returns the bytes it
 * filled, and 0 at the end of the directory. */
#include "sys.h"

/* 8-aligned for the records' u64 fields; 4 KiB holds about 15 records of the
 * longest names (280 B each), and a directory larger than one buffer is read
 * over several calls. */
static char buf[4096] __attribute__((aligned(8)));

int main(int argc, char **argv)
{
    int r = 0;
    /* No operand: argv[0] becomes `.` and argv steps back onto the argc word
     * below it (never read), so the loop below runs once, for `.`. */
    if (argc < 2)
        *argv-- = ".";
    while (*++argv) {
        long fd = openat(AT_FDCWD, *argv, 0, 0), n = fd;
        while (n >= 0 && (n = getdents64(fd, buf, sizeof buf)) > 0)
            for (char *d = buf; d < buf + n; d += *(unsigned short *)(d + 16)) {
                /* The name's NUL becomes its newline, so one write prints the
                 * line; the next record starts past it, so nothing is lost.
                 * e ends one past the NUL, so e - s counts the newline too:
                 * slen plus 1 is 4 B more code, which here crosses one of the
                 * 32 B steps the flat layout aligns text to (32 B of file). */
                char *s = d + 19, *e = s;
                while (*e++)
                    ;
                e[-1] = '\n';
                if (*s != '.')
                    write(1, s, e - s);
            }
        if (n < 0)
            r = fail(*argv);
    }
    return r;
}
