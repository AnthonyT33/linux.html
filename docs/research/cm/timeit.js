// node timeit.js core.js file : encode+decode with real coder, print sizes and times
const fs = require('fs'); const { enc, dec } = require('./codec.js'); const { CM } = require(process.argv[2]);
const data = new Uint8Array(fs.readFileSync(process.argv[3] || 'payload.hA'));
let t = Date.now(); const e = enc(CM, data); const te = (Date.now() - t) / 1000;
t = Date.now(); const r = dec(CM, e, data.length); const td = (Date.now() - t) / 1000;
console.log(process.argv[2], 'bytes', e.length, 'enc', te, 'dec', td, Buffer.compare(Buffer.from(r), Buffer.from(data)) === 0 ? 'OK' : 'MISMATCH');
