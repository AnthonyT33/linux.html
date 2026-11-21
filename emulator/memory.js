// The guest memory map ("the bus").
//
// A RISC-V CPU never touches RAM directly. Every instruction fetch, load and
// store goes through one 32-bit address space, which this file models:
//
//   0x10000000 .. +0x100      UART   (device, added with addDevice)
//   0x11000000 .. +0x10000    CLINT  (device, added with addDevice)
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

/** Thrown when an access is not wholly inside RAM or inside one device. */
export class MemoryAccessError extends Error {
  constructor(address, size, kind) {
    super(`${kind} of ${size} byte(s) at ${hex32(address)} is outside RAM and every device`);
    this.name = 'MemoryAccessError';
    // The address the guest asked for, not the first bad byte, so a trap
    // handler can report exactly what the program tried to touch.
    this.address = address;
    this.size = size;
    this.kind = kind;
  }
}

function hex32(n) {
  return '0x' + n.toString(16).padStart(8, '0');
}

// Keep the low `size` bytes of value as an unsigned Number. The `>>> 0` turns
// the signed result of `&` back into the unsigned form the API promises.
function toUnsigned(value, size) {
  return (value & (2 ** (8 * size) - 1)) >>> 0;
}

// Half-open ranges [aStart, aEnd) and [bStart, bEnd): touching ends do not overlap.
function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

export class Bus {
  constructor(ramSize = DEFAULT_RAM_SIZE) {
    this.ram = new Uint8Array(ramSize);
    this.devices = []; // { base, end, device }, end is exclusive
  }

  load8(addr) { return this.load(addr, 1); }
  load16(addr) { return this.load(addr, 2); }
  load32(addr) { return this.load(addr, 4); }
  store8(addr, value) { this.store(addr, 1, value); }
  store16(addr, value) { this.store(addr, 2, value); }
  store32(addr, value) { this.store(addr, 4, value); }

  /** Map [base, base + size) to a device with load(offset, size) and store(offset, size, value). */
  addDevice(base, size, device) {
    base = base >>> 0;
    const end = base + size;
    if (overlaps(base, end, RAM_BASE, RAM_BASE + this.ram.length)) {
      throw new RangeError(`device at ${hex32(base)} overlaps RAM`);
    }
    for (const other of this.devices) {
      if (overlaps(base, end, other.base, other.end)) {
        throw new RangeError(`device at ${hex32(base)} overlaps the device at ${hex32(other.base)}`);
      }
    }
    this.devices.push({ base, end, device });
  }

  load(addr, size) {
    addr = addr >>> 0; // registers are signed int32; the bus works in unsigned addresses
    const target = this.locate(addr, size, 'load');
    if (target.device) {
      return toUnsigned(target.device.load(target.offset, size), size);
    }
    let value = 0;
    for (let i = size - 1; i >= 0; i--) { // little-endian: byte 0 is least significant
      value = value * 256 + this.ram[target.offset + i];
    }
    return value;
  }

  store(addr, size, value) {
    addr = addr >>> 0;
    // locate() throws before any byte is written, so a rejected store is all-or-nothing.
    const target = this.locate(addr, size, 'store');
    if (target.device) {
      target.device.store(target.offset, size, toUnsigned(value, size));
      return;
    }
    for (let i = 0; i < size; i++) {
      this.ram[target.offset + i] = (value >>> (8 * i)) & 0xFF;
    }
  }

  // The single place that decides where an access goes. All `size` bytes
  // must fit inside RAM or inside one device, otherwise it throws. Returns
  // { device, offset }: device is null for RAM, and offset is relative to
  // the start of whichever region was hit.
  locate(addr, size, kind) {
    const end = addr + size; // may pass 2**32; fine, Numbers are doubles
    if (addr >= RAM_BASE && end <= RAM_BASE + this.ram.length) {
      return { device: null, offset: addr - RAM_BASE };
    }
    for (const entry of this.devices) {
      if (addr >= entry.base && end <= entry.end) {
        return { device: entry.device, offset: addr - entry.base };
      }
    }
    throw new MemoryAccessError(addr, size, kind);
  }
}
