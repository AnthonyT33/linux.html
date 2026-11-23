/* hello: the smallest program on sys.h. _start (in sys.h) calls main and
 * passes its result to exit, so returning 0 is a clean exit. */
#include "sys.h"

int main(void)
{
    put(1, "hello\n");
    return 0;
}
