/* mkdir dir...: makes each directory with mode 0777; the kernel takes the umask
 * off. A failed operand prints `<dir>: failed` and the rest are still made; the
 * status is 1 if any failed. No operand does nothing and exits 0 (no usage text,
 * to save its bytes), and there are no options, so no -p. */
#include "sys.h"

int main(int argc, char **argv)
{
    int r = 0;
    (void)argc;
    while (*++argv)
        if (mkdirat(AT_FDCWD, *argv, 0777) < 0)
            r = fail(*argv);
    return r;
}
