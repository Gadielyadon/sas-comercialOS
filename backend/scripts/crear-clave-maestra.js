// Crea (o cambia) la clave maestra del Panel del sistema de AxSoft.
// Uso, desde la carpeta backend de tu PC:   node scripts/crear-clave-maestra.js
// Guarda solo la versión encriptada en src/config/clave-maestra.js. Después: git commit + git push.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcrypt');

const ARCHIVO = path.join(__dirname, '..', 'src', 'config', 'clave-maestra.js');

function preguntarOculto(texto) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.stdoutMuted = true;
    rl._writeToOutput = function (s) { if (rl.stdoutMuted && !s.startsWith(texto)) rl.output.write(s.includes('\n') ? '\n' : '*'); else rl.output.write(s); };
    rl.question(texto, r => { rl.close(); resolve(r); });
  });
}

(async () => {
  console.log('\n  Clave maestra de AxSoft (Panel del sistema, igual en todos los clientes)\n');
  const a = await preguntarOculto('  Escribí la clave nueva (mínimo 8 caracteres): ');
  if (!a || a.length < 8) { console.log('\n  ✖ Muy corta. No se cambió nada.\n'); process.exit(1); }
  const b = await preguntarOculto('  Repetila: ');
  if (a !== b) { console.log('\n  ✖ No coinciden. No se cambió nada.\n'); process.exit(1); }
  const hash = bcrypt.hashSync(a, 12);
  let txt = fs.readFileSync(ARCHIVO, 'utf8');
  txt = txt.replace(/hash:\s*'[^']*'/, `hash: '${hash}'`);
  fs.writeFileSync(ARCHIVO, txt);
  console.log('\n  ✔ Listo. Ahora hacé git commit y git push, y actualizá los clientes como siempre.');
  console.log('    Guardá la clave en un lugar seguro: no se puede recuperar, solo crear una nueva.\n');
})();
