/* sh: /bin/sh, our shell. A shell is a loop of read, split and run:
 * 1. print the prompt `# ` on fd 2, as dash and bash print PS1, so stdout holds
 *    only command output. It comes before every read, tty or not (no isatty);
 * 2. read one line from fd 0, one byte at a time, so nothing past the `\n` is
 *    taken from the next line;
 * 3. split it with tok (tok.h) into stages at `;` and `|`, words and
 *    redirections;
 * 4. run each stage: the builtins cd, pwd, echo and exit, or else /bin/<name>
 *    through vfork and execve, reaped with waitid.
 *
 * The shell does no line editing and no echo: the kernel's tty does both
 * (n_tty with ICANON and ECHO), and it turns the Enter key's CR into `\n`
 * (ICRNL) before read returns the line.
 *
 * The line is cut at LINE-1 bytes: a longer line is read as 1023-byte pieces,
 * each run as a line of its own. End of input (a pipe closing, or Ctrl-D at the start
 * of a line on the console) or a read error exits 0, dropping a partial line, and init starts a new shell.
 * Every buffer is static and sized so that no typed line can overrun it.
 *
 * Pipes and redirections: every fd is moved in the shell itself, before vfork,
 * with dup3 onto fds 0 and 1, so the vfork child stays execve-or-exit and a
 * builtin needs no case of its own: it just writes to an fd 1 that is already
 * the pipe or the file. At start-up the shell keeps its own fds 0 and 1 as
 * close-on-exec copies on fds 10 and 11 (dup3 needs a fixed target). Each stage
 * first puts fd 1 back, which also drops the shell's copy of the previous
 * pipe's write end, so its reader can see end of file. A pipeline's stages all
 * start before any wait, because a writer can block on a full pipe (64 KiB)
 * until its reader runs. After the last stage the shell puts fd 0 back, which
 * drops its read end, so a writer whose reader has gone gets EPIPE, and then
 * reaps every child it has (it has no background jobs).
 *
 * A redirection that fails to open prints `<target>: not found` and skips its
 * stage's command; the other stages still run.
 *
 * Status: the last stage's exit status, if it ran a command, 127 meaning "not
 * found" (its execve failed), any other non-zero value printing `[exit N]`. The
 * child cannot tell us any other way: under qemu-user vfork is a plain fork, so
 * a store to our memory would never reach us. A child killed by signal S prints
 * `[exit S]`. */
#include "sys.h"
#include "tok.h"

static char line[LINE], *av[LINE / 2 + 1], *rv[2 * LINE - 1], path[LINE + 5], cwd[256], num[16];
static int si[32]; /* the 128-byte siginfo; si[3] is the child's pid, si[5] its exit status */

static void nf(const char *s)
{
    put(2, s);
    put(2, ": not found\n");
}

static char *cpy(char *d, const char *s)
{
    while ((*d = *s++))
        d++;
    return d;
}

/* Moves fd f onto fd t (dup3 closes whatever t was), then closes f, except the
 * saved fds 10 and 11, which stay. Restores going through here too keeps dup3
 * at three call sites: with five, gcc -Os outlines it, which measured 76 B
 * larger. */
static void mv(int f, int t)
{
    dup3(f, t, 0);
    if (f < 10)
        close(f);
}

int main(int argc, char **argv, char **envp)
{
    (void)argc, (void)argv;
    /* O_CLOEXEC: they are the shell's own, so no child inherits them. */
    dup3(0, 10, O_CLOEXEC);
    dup3(1, 11, O_CLOEXEC);
    int sep = 0, pf[2];
    for (;;) {
        long n = 0;
        put(2, "# ");
        for (; n < LINE - 1; n++) {
            if (read(0, line + n, 1) <= 0)
                exit(0); /* not return: main then needs no epilogue (52 B) */
            if (line[n] == '\n')
                break;
        }
        line[n] = 0;
        char *p = line;
        do {
            long pid = 0;
            mv(11, 1);
            if (sep == '|')
                mv(pf[0], 0);
            sep = tok(&p, av, rv);
            if (sep == '|') {
                /* O_CLOEXEC: the read end stays open here while the writer is
                 * forked; a writer that inherited it would never get EPIPE. */
                pipe2(pf, O_CLOEXEC);
                mv(pf[1], 1);
            }
            char *c = av[0], *a = av[1], **r = rv;
            for (; *r; r += 2) {
                /* o is the target fd: 0 for `<`, 1 for `>` and `>>`. No
                 * O_CLOEXEC: f is closed again before any vfork. */
                int o = r[0][0] == '>';
                long f = openat(AT_FDCWD, r[1], o ? O_WRONLY | O_CREAT | (r[0][1] ? O_APPEND : O_TRUNC) : 0, 0666);
                if (f < 0) {
                    nf(r[1]);
                    break;
                }
                mv(f, o);
            }
            if (*r || !c) {
                /* a failed redirection, or a stage with no words: no command */
            } else if (!scmp(c, "cd")) {
                if (!a)
                    a = "/";
                if (chdir(a) < 0)
                    nf(a);
            } else if (!scmp(c, "pwd")) {
                long k = getcwd(cwd, sizeof cwd);
                if (k > 0) {
                    cwd[k - 1] = '\n'; /* k counts the NUL, so it becomes the newline */
                    write(1, cwd, k);
                }
            } else if (!scmp(c, "echo")) {
                for (char **w = av + 1; *w; w++) {
                    put(1, *w);
                    if (w[1])
                        put(1, " ");
                }
                put(1, "\n");
            } else if (!scmp(c, "exit")) {
                int v = 0;
                while (a && *a)
                    v = v * 10 + *a++ - '0';
                exit(v);
            } else {
                cpy(cpy(path, "/bin/"), c);
                /* The child keeps to sys.h's vfork contract: execve, else exit.
                 * Its arguments were all computed above, so it stores nothing;
                 * the pid is kept only on the parent's side of the test. */
                long k = vfork();
                if (!k) {
                    execve(path, av, envp);
                    exit(127);
                }
                pid = k;
            }
            if (sep != '|') {
                mv(10, 0);
                unsigned v = 0;
                /* Until -ECHILD: every child is this pipeline's. Only the last
                 * stage's status counts, as POSIX's $? for a pipeline. */
                while (waitid(P_ALL, 0, si, WEXITED) >= 0)
                    if (si[3] == pid)
                        v = si[5];
                if (v == 127)
                    nf(c);
                else if (v) {
                    char *d = num + sizeof num - 1; /* num's last byte stays 0 */
                    *--d = '\n';
                    *--d = ']';
                    do
                        *--d = '0' + v % 10;
                    while (v /= 10);
                    put(2, "[exit ");
                    put(2, d);
                }
            }
        } while (sep);
    }
}
