// A small ELF32 loader for the riscv-tests harness (test-only, never shipped).
//
// ELF is the file format a compiler and linker produce. This loader reads only
// the three parts it needs, in the order they appear in the file:
//
//   1. The ELF header (52 bytes at offset 0). It starts with the magic 7f 'E' 'L'
//      'F', then EI_CLASS (byte 4: 1 = 32-bit), EI_DATA (byte 5: 1 = little-endian)
//      and, at offset 18, e_machine (243 = RISC-V). The loader refuses anything else
//      so a wrong file fails loudly rather than loading garbage. The header also
//      holds e_entry (the address of the first instruction) and where the two
//      header tables are: e_phoff/e_phnum (program headers), e_shoff/e_shnum
//      (section headers).
//
//   2. Program headers (32 bytes each) say what the loader must put in memory.
//      Only PT_LOAD (type 1) entries matter: copy p_filesz bytes from file offset
//      p_offset to the physical address p_paddr. When p_memsz is larger than
//      p_filesz the extra bytes are .bss (zero-initialised data that takes no room
//      in the file), so the loader zeroes them. The loader uses p_paddr, the load
//      address, and not p_vaddr, the address the program was linked to run at: on
//      a machine without an MMU they are normally equal, and an ELF where they
//      differ is telling a loader where to put the bytes, which is the paddr.
//
//   3. Section headers (40 bytes each) describe the file for linkers and debuggers,
//      not for running it, so a loader can skip them. We need one: the symbol
//      table (SHT_SYMTAB, type 2). Each 16-byte entry holds a name (an offset into
//      the string table section that sh_link points to) and a value (an address).
//      The harness looks up `tohost` here to learn where the test reports its result.

import { RAM_BASE } from '../emulator/memory.js';

const PT_LOAD = 1, SHT_SYMTAB = 2;

// Copies the PT_LOAD segments of `bytes` into bus.ram and returns the entry point
// and the symbol table as { entry, symbols } (unsigned numbers).
export function loadElf(bytes, bus) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = v.getUint32(0, false);
  if (magic !== 0x7f454c46 || bytes[4] !== 1 || bytes[5] !== 1 || v.getUint16(18, true) !== 243) {
    throw new Error('not a 32-bit little-endian RISC-V ELF');
  }
  const u32 = (at) => v.getUint32(at, true);
  const u16 = (at) => v.getUint16(at, true);

  for (let i = 0, ph = u32(28); i < u16(44); i++, ph += u16(42)) {
    if (u32(ph) !== PT_LOAD) continue;
    const [offset, paddr, filesz, memsz] = [u32(ph + 4), u32(ph + 12), u32(ph + 16), u32(ph + 20)];
    const at = paddr - RAM_BASE;
    if (at < 0 || at + memsz > bus.ram.length) throw new Error('segment outside RAM at 0x' + paddr.toString(16));
    bus.ram.set(bytes.subarray(offset, offset + filesz), at);
    bus.ram.fill(0, at + filesz, at + memsz);
  }

  const symbols = {};
  const shdr = (n) => u32(32) + n * u16(46); // file offset of section header n
  for (let i = 0; i < u16(48); i++) {
    const sh = shdr(i);
    if (u32(sh + 4) !== SHT_SYMTAB) continue;
    const names = u32(shdr(u32(sh + 24)) + 16); // sh_link: the string table's sh_offset
    for (let s = u32(sh + 16); s < u32(sh + 16) + u32(sh + 20); s += 16) {
      const start = names + u32(s);
      let end = start;
      while (bytes[end]) end++;
      if (end > start) symbols[String.fromCharCode(...bytes.subarray(start, end))] = u32(s + 4);
    }
  }
  return { entry: u32(24), symbols };
}
