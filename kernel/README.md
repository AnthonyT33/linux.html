# kernel/

The pinned kernel release (`VERSION`: version, URL, SHA-256) and `fetch.sh`, which downloads it into the git-ignored `.cache/` and refuses a wrong checksum. Kernel config, patches and the build script come in Milestone 5. Kernel source is never committed. `test-fetch.sh` tests `fetch.sh`.
