/* Checker program for tests/sys.test.mjs. It uses only userland/sys.h plus the constants below,
   and runs as a static RV32 ELF under qemu-riscv32. The first argument picks a mode. The modes
   files, pipes, procs, zombie and privileged print one "PASS name" or "FAIL name" line per check and then
   DONE; args and exit print what the test reads. The check names are what the test file looks for. */
#include "sys.h"

#define O_RDONLY 0
#define O_WRONLY 1
#define O_CREAT 0100
#define O_DIRECTORY 0200000
#define AT_REMOVEDIR 0x200
#define P_PID 1
#define CLD_EXITED 1

static long buf[128]; /* 512 bytes, word aligned for getdents64 */
static int si[32];    /* 128-byte siginfo */

static void chk(const char *name, int ok)
{
    put(1, ok ? "PASS " : "FAIL ");
    put(1, name);
    put(1, "\n");
}

static int eqn(const void *p, const char *s, long n)
{
    const char *c = p;
    for (long i = 0; i < n; i++)
        if (c[i] != s[i])
            return 0;
    return 1;
}

static int mode_args(int argc, char **argv, char **envp)
{
    for (int i = 0; i < argc; i++) {
        put(1, argv[i]);
        put(1, "\n");
    }
    for (int i = 0; envp[i]; i++) {
        put(1, envp[i]);
        put(1, "\n");
    }
    return argc;
}

static void inner(void)
{
    exit(42);
}

static void outer(void)
{
    inner();
    put(1, "after\n");
}

static void mode_files(void)
{
    char *b = (char *)buf;
    long fd, n, off;
    int found = 0;

    chk("slen_empty", slen("") == 0);
    chk("slen_abc", slen("abc") == 3);
    chk("scmp_equal", scmp("x", "x") == 0);
    chk("scmp_less", scmp("a", "b") < 0);
    chk("scmp_longer_is_greater", scmp("ab", "a") > 0);
    chk("scmp_shorter_is_less", scmp("a", "ab") < 0);
    chk("scmp_high_byte_is_unsigned", scmp("\xc3", "a") > 0);

    chk("mkdirat", mkdirat(AT_FDCWD, "d", 0755) == 0);
    chk("mkdirat_again_eexist", mkdirat(AT_FDCWD, "d", 0755) == -17);
    chk("chdir_d", chdir("d") == 0);

    fd = openat(AT_FDCWD, "f", O_CREAT | O_WRONLY, 0644);
    chk("openat_create", fd >= 3);
    chk("write_5", write(fd, "abcde", 5) == 5);
    chk("close", close(fd) == 0);
    chk("close_again_ebadf", close(fd) == -9);

    fd = openat(AT_FDCWD, "f", O_RDONLY, 0);
    n = read(fd, buf, 16);
    chk("read_5", n == 5);
    chk("read_content", eqn(b, "abcde", 5));
    chk("read_eof", read(fd, buf, 16) == 0);
    close(fd);

    fd = openat(AT_FDCWD, ".", O_RDONLY | O_DIRECTORY, 0);
    n = getdents64(fd, buf, 512);
    chk("getdents64_positive", n > 0);
    for (off = 0; off + 19 < n;) {
        long reclen = (unsigned char)b[off + 16] | (unsigned char)b[off + 17] << 8;
        if (!scmp(b + off + 19, "f"))
            found = 1;
        if (reclen <= 0)
            break;
        off += reclen;
    }
    chk("getdents64_finds_f", found);
    close(fd);

    chk("openat_directory_flag_on_file_enotdir", openat(AT_FDCWD, "f", O_DIRECTORY, 0) == -20);
    chk("unlinkat_file", unlinkat(AT_FDCWD, "f", 0) == 0);
    chk("openat_after_unlink_enoent", openat(AT_FDCWD, "f", O_RDONLY, 0) == -2);
    chk("chdir_up", chdir("..") == 0);
    chk("unlinkat_removedir", unlinkat(AT_FDCWD, "d", AT_REMOVEDIR) == 0);
}

static void mode_pipes(void)
{
    int p[2];
    char *b = (char *)buf;

    chk("pipe2", pipe2(p, 0) == 0);
    chk("pipe2_two_distinct_fds_from_3", p[0] >= 3 && p[1] >= 3 && p[0] != p[1]);
    chk("pipe_write_2", write(p[1], "hi", 2) == 2);
    chk("pipe_read_hi", read(p[0], buf, 16) == 2 && eqn(b, "hi", 2));
    chk("dup3_returns_newfd", dup3(p[1], 9, 0) == 9);
    chk("dup3_write_reaches_pipe", write(9, "yo", 2) == 2 && read(p[0], buf, 16) == 2 && eqn(b, "yo", 2));
    chk("dup3_same_fd_einval", dup3(9, 9, 0) == -22);
}

static void mode_procs(char **envp)
{
    static char *sh[] = {"sh", "-c", "exit 7", 0}; /* static: an automatic initialiser makes gcc call memcpy */
    static char *env[] = {"env", 0};
    static char *only[] = {"SYS_T=1", 0};
    static char *none[] = {0};
    char *b = (char *)buf;
    int p[2];
    long pid, n, len = 0;

    pid = vfork();
    if (pid == 0) {
        execve("/bin/sh", sh, envp);
        exit(127);
    }
    chk("vfork_parent_gets_pid", pid > 0);
    chk("waitid_sh_ok", waitid(P_PID, pid, si, WEXITED) == 0);
    chk("siginfo_pid_is_child", si[3] == pid);
    chk("siginfo_code_is_exited", si[2] == CLD_EXITED);
    chk("siginfo_status_is_7", si[5] == 7);

    pipe2(p, 0);
    pid = vfork();
    if (pid == 0) {
        dup3(p[1], 1, 0);
        execve("/usr/bin/env", env, only);
        exit(127);
    }
    close(p[1]);
    for (;;) {
        n = read(p[0], b + len, 64 - len);
        if (n <= 0)
            break;
        len += n;
    }
    chk("child_stdout_through_pipe_exact", n == 0 && len == 8 && eqn(b, "SYS_T=1\n", 8));
    close(p[0]);
    waitid(P_PID, pid, si, WEXITED);

    pid = vfork();
    if (pid == 0) {
        if (execve("/nonexistent", none, none) == -2)
            exit(5);
        exit(6);
    }
    chk("waitid_failed_exec_ok", waitid(P_PID, pid, si, WEXITED) == 0);
    chk("failed_execve_is_enoent_then_exit_5", si[2] == CLD_EXITED && si[5] == 5);
}

static void mode_zombie(void)
{
    long pid, second;

    pid = vfork();
    if (pid == 0)
        exit(9);
    chk("kill_zero_sees_unreaped_child", kill(pid, 0) == 0);
    chk("waitid_pid_ok", waitid(P_PID, pid, si, WEXITED) == 0);
    chk("siginfo_status_is_9", si[5] == 9);
    chk("kill_zero_after_reap_is_esrch", kill(pid, 0) == -3);

    second = vfork();
    if (second == 0)
        exit(4);
    chk("waitid_all_ok", waitid(P_ALL, 0, si, WEXITED) == 0);
    chk("siginfo_pid_is_second_child", si[3] == second);
}

static void mode_privileged(const char *dir)
{
    long m = mount("none", dir, "tmpfs", 0, 0);
    long s = syslog(10, 0, 0);

    chk("mount_reaches_kernel", m == -1 || m == 0);
    chk("syslog_reaches_kernel", s == -1 || s > 0);
}

int main(int argc, char **argv, char **envp)
{
    int r = 0;

    if (argc < 2)
        return 99;
    if (!scmp(argv[1], "args"))
        return mode_args(argc, argv, envp);
    if (!scmp(argv[1], "exit")) {
        outer();
        return 0;
    }
    if (!scmp(argv[1], "files"))
        mode_files();
    else if (!scmp(argv[1], "pipes"))
        mode_pipes();
    else if (!scmp(argv[1], "procs"))
        mode_procs(envp);
    else if (!scmp(argv[1], "zombie"))
        mode_zombie();
    else if (!scmp(argv[1], "privileged") && argc > 2)
        mode_privileged(argv[2]);
    else {
        chk("known_mode", 0);
        r = 98;
    }
    put(1, "DONE\n");
    return r;
}
