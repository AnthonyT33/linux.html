/* init: process 1. It starts /bin/sh, reaps every child that exits, and starts
 * the shell again whenever the shell itself is reaped. It never returns: if pid
 * 1 exits, the kernel panics.
 *
 * What it does not do, on purpose:
 * - Open /dev/console. The kernel (console_on_rootfs in init/main.c) has already
 *   opened it as fds 0, 1 and 2 before running us, and the shell inherits them.
 * - Mount /proc. CONFIG_PROC_FS is off, so mount would only return -ENODEV.
 * - Touch any signal. SIGCHLD stays at its default: set to SIG_IGN, the kernel
 *   would reap children itself and waitid would fail with -ECHILD.
 *
 * Every orphan is reparented to pid 1 (find_new_reaper in kernel/exit.c), so
 * waitid(P_ALL) reaps the shell's leftovers too. Init sits blocked in it while
 * the shell runs, so an orphan is reaped as soon as it exits. A failed waitid
 * (-ECHILD: the vfork failed, so there is no child) also starts a new shell.
 * The child side of vfork keeps to sys.h's contract: execve, else exit. */
#include "sys.h"

static int si[32]; /* the 128-byte siginfo; si[3] is the reaped child's pid */

int main(int argc, char **argv, char **envp)
{
    (void)argc;
    /* The kernel gives us {"/init", NULL}; reuse that vector for the shell.
     * The same literal is the path, so gcc stores the string once. */
    argv[0] = "/bin/sh";
    for (;;) {
        long pid = vfork();
        if (!pid)
            exit(execve(argv[0], argv, envp));
        while (waitid(P_ALL, 0, si, WEXITED) >= 0 && si[3] != pid)
            ;
    }
}
