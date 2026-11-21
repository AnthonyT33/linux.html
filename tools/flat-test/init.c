/* Test init: calls, static+global data, pointer tables, function pointers,
 * a switch (jump table), recursion, bss. No libc. Prints PASS/FAIL lines. */
static long sys(long n, long a, long b, long c) {
  register long a7 __asm__("a7") = n, a0 __asm__("a0") = a, a1 __asm__("a1") = b, a2 __asm__("a2") = c;
  __asm__ volatile("ecall" : "+r"(a0) : "r"(a7), "r"(a1), "r"(a2) : "memory");
  return a0;
}
static int len(const char *s) { int n = 0; while (s[n]) n++; return n; }
static void puts_(const char *s) { sys(64, 1, (long)s, len(s)); }

int global_counter = 41;                 /* .data, global (GOT) */
static int static_counter = 100;         /* .data, static (PC-relative) */
static char bss_buf[32];                 /* .bss */
static const char *const names[] = { "alpha", "beta", "gamma" }; /* data relocs: pointers */

static int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
static int f_inc(void) { return ++global_counter; }
static int f_dbl(void) { return static_counter *= 2; }
struct cmd { const char *name; int (*fn)(void); };
static const struct cmd cmds[] = { { "inc", f_inc }, { "dbl", f_dbl } }; /* ptr + fn ptr */

static int sw(int x) {
  switch (x) { case 0: return 10; case 1: return 11; case 2: return 13; case 3: return 17; case 4: return 19; case 5: return 23; default: return -1; }
}
static void check(const char *what, int ok) { puts_(ok ? "PASS " : "FAIL "); puts_(what); puts_("\n"); }

void _start(void) {
  check("call+recursion fib(10)=55", fib(10) == 55);
  check("global data via GOT", cmds[0].fn() == 42 && global_counter == 42);
  check("static data", cmds[1].fn() == 200);
  check("pointer table in data", names[2][0] == 'g' && len(names[1]) == 4);
  check("fn-ptr table", cmds[0].name[0] == 'i' && cmds[1].name[0] == 'd');
  check("jump table switch", sw(3) == 17 && sw(5) == 23 && sw(9) == -1);
  bss_buf[0] = 'o'; bss_buf[1] = 'k'; bss_buf[2] = 0;
  check("bss", len(bss_buf) == 2);
  puts_("INIT-DONE\n");
  sys(93, 0, 0, 0);
  for (;;);
}
