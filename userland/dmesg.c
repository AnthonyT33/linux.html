/* dmesg: prints the kernel's log ring as it is, the way `dmesg -r` does, so
 * every line keeps its `<N>` priority prefix (stripping it would cost code).
 * syslog action 3 is SYSLOG_ACTION_READ_ALL: it copies the ring without
 * consuming it (READ, 2, would) or clearing it (READ_CLEAR, 4), so dmesg can run
 * again and print the same log. Operands are ignored. */
#include "sys.h"

/* 1 << 17 is the ring's size, 2^CONFIG_LOG_BUF_SHIFT (17 in our kernel config).
 * The `<N>` prefixes make the text a little longer than the ring when it is
 * full; syslog then returns the newest records that fit. Static, so it costs
 * bss (RAM at run time), not file bytes. */
static char buf[1 << 17];

int main(void)
{
    long n = syslog(3, buf, sizeof buf);
    if (n < 0)
        return fail("dmesg");
    write(1, buf, n);
    return 0;
}
