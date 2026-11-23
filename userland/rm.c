/* rm file...: unlinks each file. Flags 0, not AT_REMOVEDIR, so a directory
 * fails (-EISDIR) and stays: there is no -r. A failed operand prints
 * `<file>: failed` and the rest are still removed; the status is 1 if any
 * failed. No operand does nothing and exits 0 (no usage text, to save its bytes). */
#include "sys.h"

int main(int argc, char **argv)
{
    int r = 0;
    (void)argc;
    while (*++argv)
        if (unlinkat(AT_FDCWD, *argv, 0) < 0)
            r = fail(*argv);
    return r;
}
