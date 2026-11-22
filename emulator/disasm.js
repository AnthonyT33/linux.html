const R = 'zero ra sp gp tp t0 t1 t2 s0 s1 a0 a1 a2 a3 a4 a5 a6 a7 s2 s3 s4 s5 s6 s7 s8 s9 s10 s11 t3 t4 t5 t6 status isa   ie tvec   scratch epc cause tval ip     vendorid archid impid hartid'.split(' '),
  hex = n => '0x' + (n >>> 0).toString(16),
  T = '2,4(1) sb sh sw|||0,2,(1) add swap lr sc xor    or    and    min    max    minu    maxu|0,1,2 add sll slt sltu xor srl or and mul mulh mulhsu mulhu div divu rem remu sub     sra|0,6 lui|||0,3(1) lb lh lw  lbu lhu|||9 fence fence.i||0,6 auipc|||1,2,5 beq bne   blt bge bltu bgeu|0,3(1) jalr||0,5 jal|  csrrw csrrs csrrc  ecall ebreak mret wfi'.split('|');

export const disasm = (w, pc = 0, op = w & 127, f3 = w >> 12 & 7, f7 = w >>> 25, i = w >> 20, rd = w >> 7 & 31, rs1 = w >> 15 & 31,
  c = i & 4095, sh = f3 % 4 == 1, a = op - 19 & -33, s = i & -32 | rd,
  [t, ...L] = (T[a ? (op ^ 32) / 4 - .75 : 4] + '').split(' '), n, q) =>
  (n = L[
    !a ? op > 32 | sh ? f7 & 95 - (op >> 5) ? 99 : f3 + f7 * 8 % 240 : f3
    : op == 47 ? f3 - 2 || f7 >> 2 == 2 && i & 31 ? 99 : f7 >> 2
    : op == 115 ? f3 ? f3 & 3 : rd | rs1 ? 9 : 5 + [0, 1, 770, 261].indexOf(c)
    : t.length ^ 3 && f3
  ]) ? (
    op == 19 ? n = n.replace(/u?$/, 'i$&')
      : op == 47 ? (n = (f7 >> 3 ^ 1 ? 'amo' : '') + n + '.w' + ['', '.rl', '.aq', '.aqrl'][f7 & 3], f7 >> 2 == 2 && (t = '0,(1)'))
      : op == 115 && f3 && (t = f3 > 4 ? (n += 'i', '0,7,8') : '0,7,1'),
    (n + ' ' + t.replace(/\d/g, x => [
      R[rd], R[rs1], op & 32 ? R[i & 31] : sh ? hex(i & 31) : i, i, s,
      hex(pc + (op & 8 ? i & -1046530 | w & 1044480 | w >> 9 & 2048 : s & -2050 | s << 11 & 2048)),
      hex(w >>> 12),
      (q = R[c - 768 & -72 ? c >> 4 == 241 && c - 3808 : (c + 16) % 56 + 32]) ? 'm' + q : hex(c),
      rs1, f3 ? '' : [24, 20].map(k => 'iorw'.replace(/./g, (c, i) => w >> k << i & 8 ? c : '') || 0),
    ][x])).trim()
  ) : '.word ' + hex(w);
