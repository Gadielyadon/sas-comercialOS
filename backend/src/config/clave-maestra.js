// ─────────────────────────────────────────────────────────────
// Clave maestra de AxSoft (la misma para TODOS los clientes).
// Abre el Panel del sistema: https://CLIENTE/admin/sistema
//
// Acá NO está la clave: está su versión encriptada (bcrypt), que no se puede
// "desencriptar". Para crearla o cambiarla, en tu PC, desde la carpeta backend:
//     node scripts/crear-clave-maestra.js
// y después git commit + git push. Llega a cada cliente con la actualización de siempre.
// ─────────────────────────────────────────────────────────────
module.exports = {
  hash: '',
};
