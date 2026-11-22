const R = 'zero ra sp gp tp t0 t1 t2 s0 s1 a0 a1 a2 a3 a4 a5 a6 a7 s2 s3 s4 s5 s6 s7 s8 s9 s10 s11 t3 t4 t5 t6'.split(' '),
  C = 'status isa   ie tvec   scratch epc cause tval ip     vendorid archid impid hartid'.split(' '),
  hex = n => '0x' + (n >>> 0).toString(16),
  set = b => 'iorw'.replace(/./g, (c, i) => b << i & 8 ? c : '') || 0,
  T = 'd,i(s) lb lh lw  lbu lhu|||f fence fence.i||d,u auipc|||t,o(s) sb sh sw|||d,t,(s) add swap lr sc xor    or    and    min    max    minu    maxu|d,s,t add sll slt sltu xor srl or and mul mulh mulhsu mulhu div divu rem remu sub     sra|d,u lui|||||||||||s,t,b beq bne   blt bge bltu bgeu|d,i(s) jalr||d,b jal|d,c,s  csrrw csrrs csrrc  ecall ebreak mret wfi'.split('|');

export const disasm = (w, pc = 0) => {
  let op = w & 127, f3 = w >> 12 & 7, f7 = w >>> 25, i = w >> 20, rd = w >> 7 & 31, rs1 = w >> 15 & 31,
    c = i & 4095, sh = f3 % 4 == 1, a = op - 19 & -33,
    [t, ...L] = (T[a ? op / 4 - .75 : 12] + '').split(' '),
    k = t.length ^ 3 && f3,
    n, q;
  !a ? op > 32 | sh && (k = f7 & 95 - (op >> 5) ? 99 : f3 + f7 * 8 % 240)
    : op == 47 ? k = f3 != 2 || f7 >> 2 == 2 && i & 31 ? 99 : f7 >> 2
    : op == 115 && (k = f3 ? f3 & 3 : w >> 7 & 8191 ? 9 : 5 + [0, 1, 770, 261].indexOf(c));
  if (!(n = L[k])) return '.word ' + hex(w);
  op == 19 ? (n = n.replace(/u?$/, 'i$&'), t = 'd,s,h')
    : op == 47 ? (n = (k >> 1 ^ 1 ? 'amo' : '') + n + '.w' + ['', '.rl', '.aq', '.aqrl'][f7 & 3], k == 2 && (t = 'd,(s)'))
    : op == 115 ? f3 ? f3 > 4 && (n += 'i', t = 'd,c,z') : t = ''
    : op == 15 && f3 && (t = '');
  return n + (t && ' ' + t.replace(/\w/g, x => ({
    d: R[rd], s: R[rs1], t: R[i & 31], i, o: i & -32 | rd,
    b: hex(pc + (op & 8 ? i & -1046530 | w & 1044480 | w >> 9 & 2048 : i & -2080 | w >> 7 & 30 | w << 4 & 2048)),
    u: hex(w >>> 12), h: sh ? hex(i & 31) : i,
    c: (q = C[c - 768 & -72 ? c >> 4 == 241 && c & 31 : (c + 16) % 56]) ? 'm' + q : hex(c),
    z: rs1, f: set(w >> 24) + ',' + set(w >> 20),
  })[x]));
};
