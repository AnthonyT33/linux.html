/* sh: /bin/sh, our shell. A shell is a loop of read, split and run:
 * 1. print the prompt `# ` on fd 2, as dash and bash print PS1, so stdout holds
 *    only command output. It comes before every read, tty or not (no isatty);
 * 2. read one line from fd 0, one byte at a time, so nothing past the `\n` is
 *    taken from the next line;
 * 3. split it with tok (tok.h) into commands at `;` and words;
 * 4. run each command: the builtins cd, pwd, echo and exit, or else /bin/<name>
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
 * Status: the child's exit status 127 means "not found" (its execve failed),
 * any other non-zero value prints `[exit N]`. The child cannot tell us any
 * other way: under qemu-user vfork is a plain fork, so a store to our memory
 * would never reach us. A child killed by signal S prints `[exit S]`. */
#include "sys.h"
#include "tok.h"

static char line[LINE], *av[LINE / 2 + 1], *rv[2 * LINE - 1], path[LINE + 5], cwd[256], num[16];
static int si[32]; /* the 128-byte siginfo; si[5] is the child's exit status */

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

int main(int argc, char **argv, char **envp)
{
    (void)argc, (void)argv;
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
        int sep;
        do {
            sep = tok(&p, av, rv);
            char *c = av[0], *a = av[1];
            if (!c)
                continue;
            if (!scmp(c, "cd")) {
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
                 * Its arguments were all computed above, so it stores nothing. */
                if (!vfork()) {
                    execve(path, av, envp);
                    exit(127);
                }
                waitid(P_ALL, 0, si, WEXITED);
                unsigned v = si[5];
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
