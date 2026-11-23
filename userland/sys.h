/* sys.h: the whole system-call layer for our userland, with no C library.
 *
 * A system call on RISC-V Linux is one instruction, `ecall`, which traps from
 * the program into the kernel. Before it, the program puts the call's number in
 * register a7 and up to six arguments in a0 to a5. The kernel answers in a0: a
 * value >= 0 on success, or a negative errno on failure (-2 is -ENOENT, -9 is
 * -EBADF). There is no `errno` variable here; every wrapper returns the
 * kernel's raw answer, so a caller tests `r < 0`.
 * Read: `man 2 syscall` (the riscv rows) and the kernel's
 * tools/include/nolibc/arch-riscv.h, which does the same thing.
 *
 * Everything is `static inline`: a program pays only for the calls it makes, and
 * an unused one neither costs a byte nor draws -Wunused-function.
 */
#ifndef SYS_H
#define SYS_H

/* The call numbers. These lines are the only place a number appears, because
 * userland/sysnr.sh checks each one against the header our kernel build
 * generates (unistd_32.h). RV32 has a smaller table than RV64: it has no wait4
 * and no vfork, which is why waitid and clone stand in for them below. */
#define __NR_getcwd 17
#define __NR_dup3 24
#define __NR_mkdirat 34
#define __NR_unlinkat 35
#define __NR_mount 40
#define __NR_chdir 49
#define __NR_openat 56
#define __NR_close 57
#define __NR_pipe2 59
#define __NR_getdents64 61
#define __NR_read 63
#define __NR_write 64
#define __NR_exit 93
#define __NR_waitid 95
#define __NR_syslog 116
#define __NR_kill 129
#define __NR_clone 220
#define __NR_execve 221

/* "Relative to the current directory" for the *at calls: RV32 has only the
 * *at forms (openat, not open), so every path call takes a directory fd. */
#define AT_FDCWD -100

/* openat's and pipe2's flags, from include/uapi/asm-generic/fcntl.h (RISC-V has
 * no override). O_RDONLY is 0, so it needs no name. O_WRONLY is spelled 1, as in
 * tests/sys-check.c, which defines its own: identical text redefines silently. */
#define O_WRONLY 1
#define O_CREAT 0100
#define O_TRUNC 01000
#define O_APPEND 02000
#define O_CLOEXEC 02000000

/* The ecall itself, one helper per argument count, so a call sets only the
 * registers it uses. `register ... __asm__("a0")` pins a variable to that
 * register; a0 is both the first argument and the result, hence "+r". The
 * "memory" clobber tells gcc the kernel may read or write any buffer we passed,
 * so it must not keep memory values cached in registers across the call. */
static inline long sc1(long n, long a)
{
    register long a7 __asm__("a7") = n, a0 __asm__("a0") = a;
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a7) : "memory");
    return a0;
}

static inline long sc2(long n, long a, long b)
{
    register long a7 __asm__("a7") = n, a0 __asm__("a0") = a, a1 __asm__("a1") = b;
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a7), "r"(a1) : "memory");
    return a0;
}

static inline long sc3(long n, long a, long b, long c)
{
    register long a7 __asm__("a7") = n, a0 __asm__("a0") = a, a1 __asm__("a1") = b;
    register long a2 __asm__("a2") = c;
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a7), "r"(a1), "r"(a2) : "memory");
    return a0;
}

static inline long sc4(long n, long a, long b, long c, long d)
{
    register long a7 __asm__("a7") = n, a0 __asm__("a0") = a, a1 __asm__("a1") = b;
    register long a2 __asm__("a2") = c, a3 __asm__("a3") = d;
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a7), "r"(a1), "r"(a2), "r"(a3) : "memory");
    return a0;
}

static inline long sc5(long n, long a, long b, long c, long d, long e)
{
    register long a7 __asm__("a7") = n, a0 __asm__("a0") = a, a1 __asm__("a1") = b;
    register long a2 __asm__("a2") = c, a3 __asm__("a3") = d, a4 __asm__("a4") = e;
    __asm__ volatile("ecall" : "+r"(a0) : "r"(a7), "r"(a1), "r"(a2), "r"(a3), "r"(a4) : "memory");
    return a0;
}

static inline long read(int fd, void *buf, long n) { return sc3(__NR_read, fd, (long)buf, n); }
static inline long write(int fd, const void *buf, long n) { return sc3(__NR_write, fd, (long)buf, n); }
static inline long openat(int dfd, const char *path, int flags, int mode)
{
    return sc4(__NR_openat, dfd, (long)path, flags, mode);
}
static inline long close(int fd) { return sc1(__NR_close, fd); }
static inline long execve(const char *path, char *const argv[], char *const envp[])
{
    return sc3(__NR_execve, (long)path, (long)argv, (long)envp);
}

/* vfork is clone(CLONE_VM | CLONE_VFORK | SIGCHLD, 0): 0x100 | 0x4000 | 17.
 * CLONE_VM shares our memory with the child (a no-MMU kernel cannot copy it
 * anyway), CLONE_VFORK pauses us until the child calls execve or exits, and
 * SIGCHLD makes it an ordinary child that waitid reaps (without it, waitid
 * without __WALL never sees it). The second argument 0 means "use my stack".
 * The contract: when vfork returns 0, the child is running on our stack, so it
 * may only call execve or exit. Returning from the function that called vfork,
 * or calling anything that writes the stack, would wreck the parent's frame.
 * vfork itself touches no stack: inlined, the ecall sits in the caller's code;
 * out of line (gcc -Os picks that when several call sites share it) it is a
 * frameless leaf whose `ret` jumps through the ra register, not a saved slot.
 * That holds at -Os, which every build here uses; at -O0 gcc gives it a frame
 * that saves ra on the stack, which a child must never overwrite. */
static inline long vfork(void) { return sc2(__NR_clone, 0x4111, 0); }

/* waitid fills a 128-byte siginfo: the child's pid is the int at byte 12, the
 * reason (CLD_EXITED is 1) at byte 8, and its exit status at byte 20. The fifth
 * argument is the rusage pointer; 0 means "not wanted". */
static inline long waitid(int which, int id, void *info, int options)
{
    return sc5(__NR_waitid, which, id, (long)info, options, 0);
}
/* waitid's first argument: P_ALL waits for any child (id is ignored). Its last:
 * WEXITED reports children that have exited, and reaps them. */
#define P_ALL 0
#define WEXITED 4

/* kill(pid, 0) sends nothing; it only checks that pid still exists (0), which
 * holds until the process is reaped, then fails with -ESRCH (-3). */
static inline long kill(int pid, int sig) { return sc2(__NR_kill, pid, sig); }

/* __builtin_unreachable tells gcc the ecall never comes back, so exit can be
 * noreturn without a trailing loop that would cost bytes. */
static inline __attribute__((noreturn)) void exit(int status)
{
    sc1(__NR_exit, status);
    __builtin_unreachable();
}

static inline long pipe2(int fd[2], int flags) { return sc2(__NR_pipe2, (long)fd, flags); }
static inline long dup3(int oldfd, int newfd, int flags) { return sc3(__NR_dup3, oldfd, newfd, flags); }
static inline long mount(const char *src, const char *dst, const char *type, unsigned long flags, const void *data)
{
    return sc5(__NR_mount, (long)src, (long)dst, (long)type, flags, (long)data);
}
static inline long getdents64(int fd, void *buf, long n) { return sc3(__NR_getdents64, fd, (long)buf, n); }
static inline long mkdirat(int dfd, const char *path, int mode) { return sc3(__NR_mkdirat, dfd, (long)path, mode); }
static inline long unlinkat(int dfd, const char *path, int flags) { return sc3(__NR_unlinkat, dfd, (long)path, flags); }
static inline long chdir(const char *path) { return sc1(__NR_chdir, (long)path); }
/* getcwd returns the path's length including its NUL, or a negative errno. */
static inline long getcwd(char *buf, long n) { return sc2(__NR_getcwd, (long)buf, n); }
static inline long syslog(int type, char *buf, int n) { return sc3(__NR_syslog, type, (long)buf, n); }

static inline long slen(const char *s)
{
    const char *p = s;
    while (*p)
        p++;
    return p - s;
}

/* 0 if equal, else the sign of the first differing byte read as unsigned
 * (the end of the shorter string is a 0 byte, so it compares as smaller). */
static inline int scmp(const char *a, const char *b)
{
    while (*a && *a == *b)
        a++, b++;
    return (unsigned char)*a - (unsigned char)*b;
}

static inline long put(int fd, const char *s) { return write(fd, s, slen(s)); }

/* The tools' one error report, `<s>: failed` on fd 2, with no errno text; it
 * returns the exit status 1, so a caller can write `r = fail(op)`. The fixed
 * text is a counted write, not a second put: with one put call per program gcc
 * inlines it instead of keeping an out-of-line copy (and its .eh_frame entry),
 * which measured 60 to 120 B smaller per tool. */
static inline int fail(const char *s)
{
    put(2, s);
    write(2, ": failed\n", 9);
    return 1;
}

/* _start: where the kernel begins a program. It is not a C function, because at
 * entry there is no return address and the arguments are on the stack, not in
 * registers. Both the ELF and the flat loader lay the stack out as:
 *   sp -> argc, argv[0] ... argv[argc-1], NULL, envp[0] ... NULL
 * so argc is the word at sp, argv starts at sp+4, and envp starts one word past
 * argv's NULL: argv + 4*(argc+1). Those go in a0, a1, a2, the first three
 * argument registers, and main's result (in a0) becomes exit's status.
 * No gp setup: every build uses -mno-relax, so no code addresses through gp.
 * No realigning sp to 16: both loaders already align it enough for ILP32
 * (the flat loader's create_flat_tables rounds sp down to FLAT_STACK_ALIGN, at
 * least 8 on RISC-V; docs/notes/m6.md records the sp probe on a real boot).
 * main is called through its GOT entry (lga, then jalr), not with jal. The flat
 * loader treats the start of the data segment as the GOT and relocates every
 * word up to a -1 terminator; a program whose GOT is empty (all static, like
 * hello) has no terminator there, so the loader relocates its string bytes and
 * refuses it ("reloc outside program"). _start is in every program, so this
 * gives each one a GOT entry, and one that does real work: a mis-relocated GOT
 * crashes at the first call instead of later.
 * pushsection/popsection leave gcc's idea of the current section untouched. */
#define SYS_STR(x) #x
#define SYS_XSTR(x) SYS_STR(x)
__asm__(".pushsection .text\n"
        ".globl _start\n"
        "_start:\n"
        "  lw a0, 0(sp)\n"
        "  addi a1, sp, 4\n"
        "  slli a2, a0, 2\n"
        "  add a2, a2, a1\n"
        "  addi a2, a2, 4\n"
        "  lga t1, main\n"
        "  jalr t1\n"
        "  li a7, " SYS_XSTR(__NR_exit) "\n"
        "  ecall\n"
        ".popsection");

#endif
