# CM compressor for the RV32 kernel payload (issue #77 research)

Files (this dir): cm.js (model, shared enc/dec), codec.js (32-bit binary arithmetic coder + CLI:
`node codec.js ./cm.js <filtered payload> out.cm`), filter_enc.js (forward RISC-V filter + assertion),
unfilter.js (decoder-side inverse), mkdec2.js (composes decoder.js = CM + unfilter + range decoder U(d,n)),
decoder.js / decoder.min.js (2,845 B, terser --toplevel -m -c passes=3 -f ascii_only), payload.cm (298,415 B).

Model: bitwise, 15 hashed contexts, each a 32-bit slot (16-bit p, 4-bit count, 9-bit check) in a 2^23
Int32Array (32 MB), 2-way associative. Three mixers (weight sets selected by pos+partial byte, match length,
opcode) averaged by a final mixer, then an APM on (pos, partial byte). Memory about 42 MB.
Contexts (pos = byte index within 32-bit LE word, part = already-decoded bytes of current word):
 1 pos; 2 c1; 3 c1,c2; 4 c1..c3; 5 c1..c4; 6 c1..c6 (hashed); 7 c4,c8 (same byte of previous 2 words);
 8 c1,c4; 9 match(min 5) expected byte+length; 10 match(min 2); 11 part + low 12 bits of prev word
 (opcode+rd); 12 c2,c3; 13 part + whole word two back; 14 part + opcode/funct fields (bits 7-11 masked
 to 3968 = rs/funct) of the last 3 words; 15 part + masked prev two words (28799 keeps opcode, funct3, rs1 bits).
Filter (own, bijective, xz-like layout): JAL with rd in {1,5} -> absolute target; AUIPC+following word pair
-> absolute address big-endian. Requires no unpaired auipc x2 word (encoder asserts; true for this Image).
Squash/stretch tables built with multiply only (no Math.exp) for cross-engine determinism.

CAVEATS: model constants, context set and masks were tuned on this exact Image (not held out), so the 16.7%
gain over xz is optimistic for any other kernel; a re-tune is needed per build. Node decode 7.7-8.2 s; page
estimate 2-3x. Decoder is 2,845 B, over the 2.5 KB goal (397 B is the filter).
