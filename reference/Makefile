# Reference parser built against the libconfig C library the servers use.
# FMI builds ship libconfig 1.7 under /usr/libconfig17; elsewhere the system libconfig is used.

PKG_CONFIG_PATH := /usr/libconfig17/lib/pkgconfig:$(PKG_CONFIG_PATH)
export PKG_CONFIG_PATH

CFLAGS := -O2 -Wall -Wextra $(shell pkg-config --cflags libconfig)
LIBS := $(shell pkg-config --libs libconfig)
RPATH := $(shell pkg-config --variable=libdir libconfig)

config-dump: config-dump.c
	$(CC) $(CFLAGS) -o $@ $< $(LIBS) -Wl,-rpath,$(RPATH)

clean:
	rm -f config-dump

.PHONY: clean
