/* sh: a stub /bin/sh until the real shell (issue #54) replaces it. It reads no
 * input: it prints, proves that init reaps orphans, and exits, so init's
 * respawn shows on the console as `stub sh` / `reaped` repeated forever.
 *
 * The orphan: a child C makes a grandchild D, and both exit at once. D's parent
 * C is gone, so the kernel hands D to pid 1, and only init can reap it. While D
 * is unreaped (alive or a zombie), kill(D, 0) returns 0; once init reaps it,
 * -ESRCH. Without this, an init that only waits for the shell's own pid would
 * look correct.
 *
 * C stores D's pid in d, a static, so we can read it after C is gone. That
 * breaks sys.h's vfork rule (a child only calls execve or exit) in the one way
 * that is safe: CLONE_VM means C writes our own memory, and the store is to a
 * global, not to the stack frame we share. D runs and exits before C resumes
 * (CLONE_VFORK), so D's own store of 0 comes first and C's pid store wins. The
 * "memory" clobber on kill's ecall makes the loop re-read d each time. */
#include "sys.h"

static int d;

int main(void)
{
    put(1, "stub sh\n");
    if (!vfork()) {
        d = vfork();
        exit(0);
    }
    while (!kill(d, 0))
        ;
    put(2, "reaped\n");
    return 0;
}
