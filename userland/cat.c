/* cat [file...]: copies each file to fd 1 in order, or fd 0 when there is no
 * operand. Bytes go through counted writes, never a NUL scan, so binary files
 * copy whole. A file that cannot be opened or read (a directory reads as
 * -EISDIR) prints `<file>: failed`, and cat goes on with the next; the status is
 * 1 if any failed. Bytes already written before a read error stay written, and
 * write errors are ignored. There is no `-` operand for stdin.
 * No close: exit closes every fd, and the shell passes far fewer operands than
 * the 1,024-fd limit. */
#include "sys.h"

static char buf[4096];

int main(int argc, char **argv)
{
    int r = 0;
    /* With no operand, a starts at argv[0] and stands for stdin: its slot names
     * a stdin read error, and the loop ends at argv[1], the NULL after it. */
    char **a = argv + (argc > 1);
    do {
        long fd = a > argv ? openat(AT_FDCWD, *a, 0, 0) : 0, n = fd;
        while (n >= 0 && (n = read(fd, buf, sizeof buf)) > 0)
            write(1, buf, n);
        if (n < 0)
            r = fail(*a);
    } while (*++a);
    return r;
}
