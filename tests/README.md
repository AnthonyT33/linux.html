# tests/

RISC-V instruction tests and a boot test that waits for a shell prompt, run with `node --test` (`make test`). `makefile-test.sh` checks the Makefile itself and is run by hand inside the container:

    docker run --rm -v "$PWD":/work -w /work linuxhtml-tools sh tests/makefile-test.sh
