// The guest memory map ("the bus").
//
// A RISC-V CPU never touches RAM directly. Every instruction fetch, load and
// store goes through one 32-bit address space, which this file models:
//
//   0x10000000 .. +0x100      UART   (device, added with addDevice)
//   0x11000000 .. +0x10000    CLINT  (device, added with addDevice)
//   0x11100000 .. +0x1000     syscon (device, added with addDevice)
//   0x80000000 .. +RAM size   RAM    (plain little-endian bytes)
//   everything else           nothing there: the access throws
//
// This is the "fetch" and "memory" half of the fetch-decode-execute cycle:
// cpu.js asks the bus for the instruction word at pc, and load/store
// instructions ask it for data. The bus knows nothing about the CPU.
//
// Browser-safe on purpose: only typed arrays, no Node APIs.

export const RAM_BASE = 0x80000000;
export const DEFAULT_RAM_SIZE = 0x4000000; // 64 MiB, like the reference machine

/** '0x' plus 8 lowercase hex digits, for error messages. */
export const hex = n => '0x' + (n >>> 0).toString(16).padStart(8, '0');

/** Thrown when an access is not wholly inside RAM or inside one device. */
export class MemoryAccessError extends Error {
  constructor(address, size, kind) {
    super(kind + ' ' + hex(address));
    this.name = 'MemoryAccessError';
    // The address the guest asked for, not the first bad byte, so a trap
    // handler can report exactly what the program tried to touch.
    this.address = address;
    this.size = size;
    this.kind = kind;
  }
}

// Keep the low `size` bytes as an unsigned Number. For size 4 the mask is
// 0xffffffff, which `&` sees as -1: the result is the int32 form, and `>>> 0`
// turns it back into the unsigned form the API promises. The mask is a shift
// of -1, not `2 ** (8 * size) - 1`: `**` is a floating-point pow on the hottest
// path and cost half the boot time (2.2x slower, measured in #34).
const mask = (value, size) => (value & -1 >>> 32 - 8 * size) >>> 0;

export class Bus {
  constructor(ramSize = DEFAULT_RAM_SIZE) {
    const ram = this.ram = new Uint8Array(ramSize);
    // [base, end, device] with end exclusive. RAM is just the first region,
    // so lookup and the overlap check need no special case for it.
    this.regions = [[RAM_BASE, RAM_BASE + ramSize, {
      // Little-endian: byte 0 is least significant, so build from the top byte down.
      load(offset, size) { let value = 0; while (size--) value = value * 256 + ram[offset + size]; return value; },
      // Uint8Array keeps only the low 8 bits of each write.
      store(offset, size, value) { while (size--) ram[offset + size] = value >>> 8 * size; },
    }]];
  }

  load8(addr) { return this.go(addr, 1); }
  load16(addr) { return this.go(addr, 2); }
  load32(addr) { return this.go(addr, 4); }
  store8(addr, value) { this.go(addr, 1, value); }
  store16(addr, value) { this.go(addr, 2, value); }
  store32(addr, value) { this.go(addr, 4, value); }

  /** Map [base, base + size) to a device with load(offset, size) and store(offset, size, value).
   store() must return undefined: SC.W keeps a store's result (see rv32i.js). */
  addDevice(base, size, device) {
    base >>>= 0;
    // Half-open ranges, so a device that ends where another begins is fine.
    for (const [start, end] of this.regions) if (base < end && start < base + size) throw RangeError();
    this.regions.push([base, base + size, device]);
  }

  // The one place every access goes through: a load when value is undefined,
  // otherwise a store. All `size` bytes must fit in one region, and the
  // check comes before any call, so a rejected store writes nothing.
  // cpu.js (the fetch) and rv32i.js (loads and stores) call this directly,
  // passing the width.
  go(addr, size, value) {
    addr >>>= 0; // registers are signed int32; the bus works in unsigned addresses
    for (const [base, end, device] of this.regions) if (addr >= base && addr + size <= end)
      return value === undefined ? mask(device.load(addr - base, size), size) : device.store(addr - base, size, mask(value, size));
    throw new MemoryAccessError(addr, size, value === undefined ? 'load' : 'store');
  }
}
