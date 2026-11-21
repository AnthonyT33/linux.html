// Tests for emulator/memory.js: the guest memory map (the "bus").
//
// A RISC-V CPU never talks to RAM directly. Every instruction fetch, load and
// store goes through one address space, and that address space is a map:
//
//   0x10000000 .. +0x100      UART   (device, registered with addDevice)
//   0x11000000 .. +0x10000    CLINT  (device, registered with addDevice)
//   0x80000000 .. +RAM size   RAM    (plain bytes, little-endian)
//   everything else           nothing there: the access is an error
//
// In the fetch-decode-execute cycle the bus is the "fetch" and the "memory"
// half: the CPU asks it for the 32-bit instruction at pc, and load/store
// instructions ask it for data. These tests pin down the contract the CPU
// relies on:
//   - byte order is little-endian, loads are unsigned (sign extension is an
//     instruction's job, not the bus's);
//   - addresses arrive as signed int32 from the register file, so the bus
//     must treat -2147483648 as 0x80000000;
//   - an access is served only if ALL its bytes sit in one region, and a
//     rejected store must not leave half-written bytes behind;
//   - devices see offsets relative to their base, never absolute addresses.
//
// Most cases use a 4096-byte bus so "the end of RAM" (E below) is close
// enough to probe byte by byte.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Bus, MemoryAccessError, RAM_BASE, DEFAULT_RAM_SIZE } from '../emulator/memory.js';

const E = 0x80001000; // end of new Bus(4096)

// A fake device that records every call. `value` is what load() returns.
function recordingDevice(value = 0) {
  const calls = [];
  return {
    calls,
    load(offset, size) { calls.push(['load', offset, size]); return value; },
    store(offset, size, v) { calls.push(['store', offset, size, v]); },
  };
}

// Asserts that fn throws a MemoryAccessError carrying exactly these fields.
function assertMemError(fn, { address, size, kind }) {
  assert.throws(fn, (e) => {
    assert.ok(e instanceof MemoryAccessError, 'expected a MemoryAccessError');
    assert.equal(e.name, 'MemoryAccessError');
    assert.equal(e.address, address);
    assert.equal(e.size, size);
    assert.equal(e.kind, kind);
    return true;
  });
}

const bytes = (bus, from, to) => Array.from(bus.ram.slice(from, to));
const allZero = (bus) => bus.ram.every((b) => b === 0);

// --- default RAM ------------------------------------------------------------

test('default bus has 64 MiB of RAM: last byte readable, the next one is an error', () => {
  assert.equal(DEFAULT_RAM_SIZE, 0x4000000);
  const bus = new Bus();
  assert.equal(bus.load8(0x83ffffff), 0);
  assertMemError(() => bus.load8(0x84000000), { address: 0x84000000, size: 1, kind: 'load' });
});

test('a byte stored at RAM_BASE+5 lands in ram[5] and reads back', () => {
  const bus = new Bus(4096);
  bus.store8(RAM_BASE + 5, 0xab);
  assert.equal(bus.ram[5], 0xab);
  assert.equal(bus.load8(RAM_BASE + 5), 0xab);
});

// --- little-endian ----------------------------------------------------------

test('store32 writes the low byte first and 16-bit loads see the halves', () => {
  const bus = new Bus(4096);
  bus.store32(RAM_BASE, 0x11223344);
  assert.deepEqual(bytes(bus, 0, 4), [0x44, 0x33, 0x22, 0x11]);
  assert.equal(bus.load16(RAM_BASE), 0x3344);
  assert.equal(bus.load16(RAM_BASE + 2), 0x1122);
});

test('load32 composes bytes 78 56 34 12 into 0x12345678', () => {
  const bus = new Bus(4096);
  bus.ram.set([0x78, 0x56, 0x34, 0x12], 8);
  assert.equal(bus.load32(RAM_BASE + 8), 0x12345678);
});

test('store16 writes exactly two bytes, low first', () => {
  const bus = new Bus(4096);
  bus.store16(RAM_BASE + 4, 0xbeef);
  assert.equal(bus.ram[4], 0xef);
  assert.equal(bus.ram[5], 0xbe);
  assert.equal(bus.ram[6], 0);
});

// --- zero-extension and truncation -----------------------------------------

test('loads are zero-extended and unsigned, never negative', () => {
  const bus = new Bus(4096);
  bus.ram[0] = 0x80;
  bus.ram.set([0xff, 0xff], 2);
  assert.equal(bus.load8(RAM_BASE), 0x80);
  assert.equal(bus.load16(RAM_BASE + 2), 0xffff);
  bus.store32(RAM_BASE + 4, -1);
  assert.equal(bus.load32(RAM_BASE + 4), 0xffffffff);
});

test('stores keep only the low 8 or 16 bits and touch no neighbour', () => {
  const bus = new Bus(4096);
  bus.store8(RAM_BASE + 8, 0x1ff);
  assert.equal(bus.ram[8], 0xff);
  assert.equal(bus.ram[9], 0);
  bus.store16(RAM_BASE + 10, 0x12345);
  assert.deepEqual(bytes(bus, 10, 12), [0x45, 0x23]);
  assert.equal(bus.ram[12], 0);
});

// --- signed address form ----------------------------------------------------

test('a signed int32 address addresses the same byte as its unsigned form', () => {
  const bus = new Bus(4096);
  bus.ram[0] = 0x5a;
  assert.equal(bus.load8(-2147483648), 0x5a);
  bus.store32(-2147483648 + 4, 0x01020304);
  assert.deepEqual(bytes(bus, 4, 8), [0x04, 0x03, 0x02, 0x01]);
});

test('address -1 is out of range and the error reports it unsigned', () => {
  const bus = new Bus(4096);
  assertMemError(() => bus.load8(-1), { address: 0xffffffff, size: 1, kind: 'load' });
});

// --- out-of-range accesses --------------------------------------------------

test('loads at the end of RAM, just below RAM and at 0 throw with size, kind and address', () => {
  const bus = new Bus(4096);
  const loads = [['load8', 1], ['load16', 2], ['load32', 4]];
  for (const [name, size] of loads) {
    for (const address of [E, 0x7fffffff, 0x00000000]) {
      assertMemError(() => bus[name](address), { address, size, kind: 'load' });
    }
  }
  assert.throws(() => bus.load32(E), /0x80001000/);
  assert.throws(() => bus.load8(0), /0x00000000/);
  assert.throws(() => bus.load8(0xabcdef00), /0xabcdef00/);
});

test('stores at the end of RAM, just below RAM and at 0 throw and write nothing', () => {
  const bus = new Bus(4096);
  const stores = [['store8', 1], ['store16', 2], ['store32', 4]];
  for (const [name, size] of stores) {
    for (const address of [E, 0x7fffffff, 0x00000000]) {
      assertMemError(() => bus[name](address, 0xffffffff), { address, size, kind: 'store' });
    }
  }
  assert.ok(allZero(bus));
});

// --- misaligned accesses ----------------------------------------------------

test('a misaligned store32 writes four consecutive bytes and nothing else', () => {
  const bus = new Bus(4096);
  bus.store32(RAM_BASE + 1, 0x11223344);
  assert.deepEqual(bytes(bus, 1, 5), [0x44, 0x33, 0x22, 0x11]);
  assert.equal(bus.ram[0], 0);
  assert.equal(bus.ram[5], 0);
  assert.equal(bus.load32(RAM_BASE + 1), 0x11223344);
});

test('a misaligned load16 reads the bytes at that exact address', () => {
  const bus = new Bus(4096);
  bus.store32(RAM_BASE + 1, 0x11223344);
  assert.equal(bus.load16(RAM_BASE + 3), 0x1122);
});

// --- the last valid bytes ---------------------------------------------------

test('the last word, half-word and byte of RAM are accessible', () => {
  const bus = new Bus(4096);
  bus.store32(E - 4, 0xa1b2c3d4);
  assert.equal(bus.load32(E - 4), 0xa1b2c3d4);
  assert.equal(bus.load16(E - 2), 0xa1b2);
  assert.equal(bus.load8(E - 1), 0xa1);
});

test('misaligned loads that end exactly at the end of RAM succeed', () => {
  const bus = new Bus(4096);
  bus.store32(E - 4, 0xa1b2c3d4); // bytes d4 c3 b2 a1 at E-4..E-1
  assert.equal(bus.load32(E - 5), 0xb2c3d400);
  assert.equal(bus.load16(E - 3), 0xb2c3);
});

// --- straddling the end of RAM ---------------------------------------------

test('loads that start inside RAM but end beyond it report the requested start address', () => {
  const bus = new Bus(4096);
  assertMemError(() => bus.load16(E - 1), { address: E - 1, size: 2, kind: 'load' });
  assertMemError(() => bus.load32(E - 3), { address: E - 3, size: 4, kind: 'load' });
  assertMemError(() => bus.load32(E - 2), { address: E - 2, size: 4, kind: 'load' });
  assertMemError(() => bus.load32(E - 1), { address: E - 1, size: 4, kind: 'load' });
});

test('a store that straddles the end of RAM throws and leaves the last bytes untouched', () => {
  const bus = new Bus(4096);
  bus.ram.fill(0x5a, 4092, 4096);
  assertMemError(() => bus.store32(E - 2, 0xaabbccdd), { address: E - 2, size: 4, kind: 'store' });
  assertMemError(() => bus.store16(E - 1, 0xbeef), { address: E - 1, size: 2, kind: 'store' });
  assert.deepEqual(bytes(bus, 4092, 4096), [0x5a, 0x5a, 0x5a, 0x5a]);
});

// --- devices ---------------------------------------------------------------

test('device loads get the offset and size, and results are masked to the access size', () => {
  const bus = new Bus(4096);
  const dev = recordingDevice(0x12345678);
  bus.addDevice(0x10000000, 0x100, dev);
  assert.equal(bus.load8(0x10000005), 0x78);
  assert.equal(bus.load16(0x10000002), 0x5678);
  assert.equal(bus.load32(0x100000fc), 0x12345678);
  assert.deepEqual(dev.calls, [['load', 5, 1], ['load', 2, 2], ['load', 0xfc, 4]]);
});

test('a device returning -1 reads as unsigned 0xFFFFFFFF (and 0xFF for a byte)', () => {
  const bus = new Bus(4096);
  bus.addDevice(0x10000000, 0x100, recordingDevice(-1));
  assert.equal(bus.load32(0x10000000), 0xffffffff);
  assert.equal(bus.load8(0x10000000), 0xff);
});

test('device stores pass offset, size and the value masked to unsigned', () => {
  const bus = new Bus(4096);
  const dev = recordingDevice();
  bus.addDevice(0x10000000, 0x100, dev);
  bus.store8(0x10000000, 0x1ff);
  bus.store16(0x10000010, 0xabcde);
  bus.store32(0x10000004, -559038737);
  assert.deepEqual(dev.calls, [
    ['store', 0, 1, 0xff],
    ['store', 0x10, 2, 0xbcde],
    ['store', 4, 4, 0xdeadbeef],
  ]);
});

test('device accesses never touch RAM and never call the other handler', () => {
  const bus = new Bus(4096);
  const dev = recordingDevice();
  bus.addDevice(0x10000000, 0x100, dev);
  bus.store32(0x10000004, 0xffffffff);
  bus.store8(0x10000008, 1);
  bus.store16(0x1000000c, 2);
  assert.equal(dev.calls.length, 3);
  assert.ok(dev.calls.every(([kind]) => kind === 'store'));
  assert.ok(allZero(bus));
});

// --- device range edges -----------------------------------------------------

test('the last byte of a device range is served with offset size-1', () => {
  const bus = new Bus(4096);
  const dev = recordingDevice(7);
  bus.addDevice(0x10000000, 0x100, dev);
  assert.equal(bus.load8(0x100000ff), 7);
  assert.deepEqual(dev.calls, [['load', 0xff, 1]]);
});

test('accesses past or straddling a device range throw and never reach the device', () => {
  const bus = new Bus(4096);
  const dev = recordingDevice(7);
  bus.addDevice(0x10000000, 0x100, dev);
  assertMemError(() => bus.load8(0x10000100), { address: 0x10000100, size: 1, kind: 'load' });
  assertMemError(() => bus.load32(0x100000fe), { address: 0x100000fe, size: 4, kind: 'load' });
  assertMemError(() => bus.store16(0x100000ff, 1), { address: 0x100000ff, size: 2, kind: 'store' });
  assert.deepEqual(dev.calls, []);
});

// --- several devices -------------------------------------------------------

test('with a UART-like and a CLINT-like device only the one that owns the address is called', () => {
  const bus = new Bus(4096);
  const uart = recordingDevice();
  const clint = recordingDevice(1);
  bus.addDevice(0x10000000, 0x100, uart);
  bus.addDevice(0x11000000, 0x10000, clint);
  bus.load32(0x11004000);
  assert.deepEqual(clint.calls, [['load', 0x4000, 4]]);
  assert.deepEqual(uart.calls, []);
  bus.store8(0x10000000, 0x41);
  assert.deepEqual(uart.calls, [['store', 0, 1, 0x41]]);
  assert.deepEqual(clint.calls, [['load', 0x4000, 4]]);
});

// --- addDevice overlap rules -----------------------------------------------

test('addDevice rejects ranges that overlap RAM or an existing device and keeps the old mapping', () => {
  const bus = new Bus(4096);
  const a = recordingDevice(1);
  const x = recordingDevice();
  bus.addDevice(0x10000000, 0x100, a);
  assert.throws(() => bus.addDevice(0x80000ff0, 0x100, x), RangeError);
  assert.throws(() => bus.addDevice(-2147483648 + 0xff0, 0x100, x), RangeError);
  assert.throws(() => bus.addDevice(0x7fffff80, 0x100, x), RangeError);
  assert.throws(() => bus.addDevice(0x100000f0, 0x100, x), RangeError);
  assert.throws(() => bus.addDevice(0x0fffff00, 0x1000, x), RangeError);
  assert.equal(bus.load8(0x100000f0), 1);
  assert.throws(() => bus.load8(0x10000100), MemoryAccessError);
  assert.throws(() => bus.load8(0x0fffff00), MemoryAccessError);
  assert.deepEqual(a.calls, [['load', 0xf0, 1]]);
  assert.deepEqual(x.calls, []);
});

test('ranges that merely touch (end equals the next base) are accepted and reached', () => {
  const bus = new Bus(4096);
  const a = recordingDevice(1);
  const c = recordingDevice(2);
  const d = recordingDevice(3);
  bus.addDevice(0x10000000, 0x100, a);
  bus.addDevice(0x10000100, 0x100, c);
  bus.addDevice(0x7fffff00, 0x100, d);
  assert.equal(bus.load8(0x10000100), 2);
  assert.deepEqual(c.calls, [['load', 0, 1]]);
  assert.equal(bus.load8(0x7fffffff), 3);
  assert.deepEqual(d.calls, [['load', 0xff, 1]]);
  assert.deepEqual(a.calls, []);
});
