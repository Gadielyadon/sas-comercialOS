# AxSoft · Celular, tablet y Distribuidora

Esta versión agrega tres cosas al mismo sistema, sin duplicarlo:

1. **Panel del sistema** (solo para vos): elegís si cada cliente es *Comercio* o *Distribuidora* y qué módulos tiene.
2. **Versión celular** (para todos): vender, escanear códigos con la cámara y consultar precios desde el teléfono o la tablet.
3. **Módulos de distribuidora**: toma de pedidos, mapa de clientes con zonas y días de visita, hoja de carga y hoja de ruta.

Todo lo que ya existía sigue funcionando igual. Un cliente que actualiza queda como **Comercio**, con lo mismo que tenía más la venta desde el celular.

---

## 1. Panel del sistema (para vos)

Se entra con una **clave maestra**, la misma para todos tus clientes. No va en el `.env`: está encriptada dentro del código y llega a cada cliente con la actualización de siempre. **Tu forma de crear clientes no cambia.**

**Una sola vez, en tu PC:**
1. Desde la carpeta `backend` corré `node scripts/crear-clave-maestra.js`.
2. Escribí la clave dos veces.
3. Se guarda encriptada en `backend/src/config/clave-maestra.js`.
4. Hacé `git commit` y `git push`, y actualizá los clientes como dice tu guía de Contabo (punto 4 o 5).

**Para cada cliente, nuevo o viejo:**
1. Entrá a `https://NOMBRE.comercialos.com/admin/sistema`.
2. Escribí tu clave maestra.
3. Elegí **Comercio** o **Distribuidora**, o prendé o apagá cada módulo. Tocá **Guardar**.
4. Al terminar, tocá **Cerrar panel**.

**Datos de seguridad:**
* Si alguien escribe mal la clave 8 veces, queda bloqueado 15 minutos.
* El administrador del negocio no puede cambiar los módulos desde Ajustes.
* Apagar un módulo no borra datos: solo lo oculta.
* Para cambiar la clave, corré el mismo script, hacé commit y push, y actualizá.
* La clave no se puede recuperar. Si la perdés, creás una nueva con el script.

| Módulo | Qué habilita |
|---|---|
| Venta desde el celular | `/movil/vender` y `/movil/precio` (prendido por defecto) |
| Toma de pedidos | `/movil/pedido`, panel **Pedidos de clientes** y **Hoja de carga** |
| Mapa de clientes y zonas | **Mapa de clientes**: ubicación, zona, días de visita y lista de precios |
| Hoja de ruta / reparto | `/movil/ruta`: entregas y visitas del día en el mapa |

---

## 2. Versión celular (todos los clientes)

* No hay nada que instalar aparte: es el mismo link de siempre. Los que ya lo tienen instalado como app reciben lo nuevo solos.
* En el teléfono aparece una barra abajo: Inicio · Vender · Pedidos/Clientes · Menú. **Vender** abre el punto de venta táctil.
* La pantalla de inicio con botones grandes (`/movil`) sigue existiendo: se llega con la flecha de volver desde Vender, o activando *"Abrir esta pantalla al entrar"*.
* **Vender** (`/movil/vender`):
  * Buscador grande, categorías y botón para **escanear con la cámara**.
  * El escáner funciona en Android (Chrome) y en iPhone (Safari).
  * También sirve un lector bluetooth/USB, o escribir el código a mano.
  * Precios con las **mismas reglas del punto de venta**: lista minorista, mayorista o tarjeta, escalones por cantidad, mayorista por cantidad y códigos de **balanza**.
  * Cobro en efectivo (con vuelto), tarjeta (con su recargo), transferencia o cuenta corriente. La cuenta corriente controla el límite de crédito.
  * Descuentos solo para quien tiene permiso de "dar descuentos".
  * Ticket para imprimir, envío por WhatsApp y **factura electrónica**, con el mismo sistema de AFIP/ARCA de la PC.
  * **Sin internet**: la venta queda guardada en el celular y se envía sola al volver la conexión. Es la misma cola de ventas pendientes del sistema.
  * En tablet acostada y en PC, el carrito queda fijo al costado.
* **Consultar precio** (`/movil/precio`): escaneás y ves el precio en todas las listas y el stock.
* **Instalar como app**: desde `/movil` aparece el botón "Instalar" en Android. En iPhone se hace con Compartir → "Agregar a inicio".
* **"Abrir esta pantalla al entrar"**: si lo activás en `/movil`, ese celular entra directo a la versión celular al iniciar sesión.

> ⚠️ La cámara del celular **solo funciona con https**, que ya tenés con certbot. Con `http://` el escáner pide escribir el código a mano.

---

## 3. Distribuidora

### Vendedores / preventistas
* Creá el usuario en **Ajustes → Usuarios** y marcale la sección **Distribución**.
* Si solo tiene Distribución (sin Ventas), al iniciar sesión entra directo al celular.
* **Tomar pedido** (`/movil/pedido`):
  1. Elige el cliente. Se puede filtrar por zona y se ve si debe plata.
  2. Si el cliente tiene **lista de precios** asignada, se aplica sola.
  3. Carga los productos tocando o escaneando. También puede **"Repetir el último pedido"** del cliente.
  4. La fecha de entrega se propone sola: el próximo día de visita del cliente, o mañana.
  5. Guarda el pedido, y si quiere se lo manda al cliente por WhatsApp.
  * Sin internet, el pedido queda en el celular y se envía al volver la conexión.

### Oficina: Pedidos de clientes (`/distribucion/pedidos`)
* Contadores de pendientes, preparados, en reparto, entregados y atrasados.
* Filtros por fecha, estado, zona y búsqueda.
* Se pueden seleccionar varios pedidos y marcarlos "Preparado" o "En reparto" de una vez.
* **Hoja de carga**: total de cada producto que hay que subir a la camioneta, más la lista de pedidos en orden de recorrido. Se imprime.
* Cada pedido se puede ver, editar, imprimir como remito (A4 o ticket), cancelar o **Entregar y cobrar**.

### Mapa de clientes (`/distribucion/mapa`)
* Todos los clientes en el mapa, con un color por zona. Los que deben tienen borde rojo.
* En la ficha de cada cliente se cargan:
  * **Ubicación**, de tres formas: tocando el mapa, buscando la dirección, o con "Estoy acá" (el GPS del celular, estando en el local del cliente).
  * **Zona**, **días de visita**, **lista de precios**, **orden en el recorrido** y notas para el repartidor.
* El botón ✨ de arriba ubica automáticamente a todos los que tienen dirección y no tienen ubicación. Después conviene revisarlos.

### Hoja de ruta (`/movil/ruta`)
* **Entregas**: los pedidos del día. **Visitas**: los clientes que tienen visita ese día y todavía no hicieron pedido.
* **Ordenar por cercanía** desde donde estás. Ese orden se puede guardar como recorrido habitual.
* **Navegar recorrido**: abre Google Maps con todas las paradas.
* **Salir a repartir**: marca todos los pedidos del día "En reparto".
* En cada parada:
  * Llamar, WhatsApp y cómo llegar.
  * **Entregar y cobrar**: abre el cobro con el pedido cargado. Si faltó algo, se ajusta la cantidad. Se cobra con cualquier medio, también a cuenta corriente.
  * **No entregado**, con el motivo.

**Importante:** un pedido **no** descuenta stock ni genera deuda. Eso pasa recién al **cobrarlo**, por la misma venta de siempre: caja, stock, cuenta corriente, auditoría y AFIP quedan iguales que en la PC. El pedido queda enlazado a la venta. Si hay que corregirlo, se anula la venta desde Historial.

---

## 4. Seguridad del ingreso (versión 3.6)

**Cliente nuevo:** el paso 8 de tu guía de Contabo queda igual. Entrás con `admin` / `admin123` y el sistema te pide elegir **tu propio usuario** (por ejemplo "marcelo", sin espacios) y una contraseña de **mínimo 8 caracteres**. Desde ese momento `admin` / `admin123` deja de funcionar.

**Clientes que ya usan el sistema:** entran igual que siempre. Solo si alguno todavía tiene la contraseña `admin123`, el sistema le pide cambiarla la próxima vez que entre.

**Usuarios:**
* El administrador crea a los demás en Ajustes → Usuarios, con el nombre de usuario que quiera.
* Ahora el nombre de usuario **se puede cambiar** después.
* No distingue mayúsculas: "Maria" y "maria" son el mismo usuario.

**Contraseñas:**
* Las nuevas deben tener mínimo 8 caracteres. Las que ya existen siguen funcionando.
* Para cambiar la propia contraseña se pide la actual.
* Cuando el administrador le cambia la contraseña a alguien, o lo desactiva, a esa persona se le cierra la sesión en todos sus equipos.

**Intentos fallidos:**
* 5 contraseñas incorrectas seguidas bloquean ese usuario 15 minutos desde esa conexión.
* 30 incorrectas desde una misma conexión, con cualquier usuario, la bloquean 15 minutos.
* 5 PIN incorrectos en el cambio de vendedor lo bloquean 5 minutos.
* Los bloqueos quedan registrados en Auditoría. Si un cliente se bloquea por error, alcanza con esperar o con reiniciar el sistema (`pm2 restart`).

**Formulario de usuarios (Ajustes → Usuarios):**
* Va ordenado en 4 pasos: datos para entrar, tipo de acceso, sucursal y qué puede usar.
* El usuario se sugiere solo a partir del nombre: con "Lucía Fernández" propone "lucia".
* Las secciones vienen agrupadas, y cada una aclara qué incluye. Por ejemplo, "Stock" incluye vencimientos y mermas, y "Presupuestos" incluye remitos.
* Hay **plantillas** de un toque: Cajero, Encargado y Repositor, y si el cliente es distribuidora también Vendedor de calle y Repartidor.
* Si se elige Administrador, la lista de secciones se oculta, porque ve todo.
* No deja guardar un empleado sin ninguna sección marcada.

**Las secciones están bloqueadas de verdad:**
* Un empleado no puede entrar a una sección que no tiene marcada, aunque escriba la dirección a mano. Antes Caja, Presupuestos, Remitos y Pedidos solo se escondían del menú.
* Desde el Punto de Venta se puede seguir guardando un presupuesto con el permiso de Ventas.
* **Pedidos de reposición** tiene ahora su propio permiso. A los empleados que ya existían se les marcó solo, así a nadie le desaparece.
* Los cambios de permisos aplican **al instante**, sin que el empleado tenga que volver a entrar.

**Siempre queda un administrador:** el sistema no deja desactivar, pasar a empleado ni borrar al último administrador. Tampoco deja que alguien borre su propio usuario.

**Claves del negocio:** la contraseña del Gmail, el token de Mercado Pago y las rutas de los certificados de AFIP ahora solo las ve el administrador. Antes cualquier empleado las podía leer.

---

## 5. Presupuestos, PDF y estado de cuenta (versión 3.7)

**Convertir un presupuesto en venta.** Abrí el presupuesto y tocá *Convertir en venta*. Te pregunta a nombre de quién va la venta (es opcional):
- *Usar [cliente]*: aparece si ya existe un cliente con ese CUIT/DNI o ese nombre.
- *Crear cliente nuevo con estos datos*: lo guarda en Clientes con lo que tenía el presupuesto (podés corregir antes).
- *Elegir otro cliente* o *Sin cliente*.

Después se abre el Punto de Venta con el carrito cargado (a los precios del presupuesto) y el cliente ya elegido, así podés cobrar o fiar en cuenta corriente. Los ítems que no están en Inventario (mano de obra, servicios) ahora se venden igual, sin tocar stock (antes daba error).

**Estados automáticos.** Ya no hay que marcar Borrador/Enviado/Aprobado:
- *Pendiente*: todavía no se vendió.
- *Vendido*: se hizo una venta desde ese presupuesto (dice cuál).
- *Vencido*: pasó la validez y no se vendió. Igual se puede vender.

**PDF con el nombre del cliente.** *Descargar PDF* en el presupuesto y en el remito baja un PDF real llamado, por ejemplo, `Presupuesto Municipalidad de Saujil P-0012.pdf` / `Remito Municipalidad de Saujil R-0009.pdf`. En el celular aparece también *Compartir*, que abre WhatsApp/mail con el PDF adjunto. Imprimir desde la computadora también propone ese nombre.

**Estado de cuenta del cliente.** En Clientes → menú del cliente → *Estado de cuenta (para mandar)*, o el botón *Estado de cuenta* dentro de Cuenta corriente. Muestra todas las compras (pagadas y fiadas) con su estado: *Pagada*, *Pago parcial (debe $…)* o *Pendiente*, los pagos recibidos y el saldo. Se puede filtrar por período, imprimir o bajar en PDF. Los pagos cancelan primero las deudas más viejas.

**Desde el celular.** El listado de presupuestos se ve en tarjetas, el formulario queda en una columna con los ítems como tarjetas y el botón Guardar siempre a la vista.

## 6. Formulario de presupuestos y remitos (versión 3.8)

**Carga con teclado.** Cantidad → `Tab` → producto (escribí y elegí con `↑` `↓` + `Enter`) → precio → `Enter`: se agrega y vuelve a Cantidad. Para poner una unidad, `Tab` desde el producto pasa a Unidad. `Ctrl+Enter` guarda. En el remito no hay precio: `Enter` en el producto ya lo agrega.

**Un solo buscador.** Encuentra Inventario, Catálogo propio y los **ítems escritos a mano** (cada uno con su etiqueta). Lo que escribís a mano se guarda solo con el último precio y unidad; si algo no lo usás más, tocá la × en la lista o entrá a *Catálogo propio e ítems guardados*.

**Unidades.** Lista única (litro, kg, gramo, metro, m², m³, cm, caja, bolsa, rollo, balde, lata, par, paquete, hora, día, servicio, global) o cualquier texto. "lt", "lts", "m2"… se entienden solos. Salen en pantalla, A4, ticket, PDF y remito ("2,5 litros"). El sistema recuerda la última unidad usada para cada producto del Inventario.

**IVA (opcional).** Arriba de los ítems: *Sin IVA* · *Sumar IVA* (21 / 10,5 / 27%, y cada ítem puede ser otra alícuota o Exento) · *IVA incluido* (no suma nada, informa el IVA contenido). Recuerda lo último que elegiste. Si el cliente es Exento, sugiere "Sin IVA".

**Precios Minorista / Mayorista.** Cambia de una vez los precios de los productos de Inventario (usa el precio mayorista cargado en el producto).

**Clientes.** Buscador arriba: encuentra Clientes y nombres usados en presupuestos anteriores. Si es nuevo, la casilla *Guardar este cliente en Clientes* (marcada) lo crea al guardar; si ya existía (mismo CUIT o nombre) lo vincula sin duplicar y completa los datos que le faltaban, sin pisar lo que ya tenía. Igual en Remitos.

**Duplicar.** En el presupuesto y en el listado: crea uno nuevo igual para editarlo.

**Convertir en venta.** Los precios llegan al carrito iguales al presupuesto (con recargo, descuento por ítem e IVA si se sumaba). Si había descuento general, avisa para aplicarlo al cobrar.

## 7. Punto de venta y menú nuevos (versión 3.9)

**Punto de venta.** Izquierda: lista de productos (buscador arriba, chips de categoría para filtrar, foto o ícono, stock y precio). Derecha: el carrito en todo el alto — foto del producto (tocala para verla en grande) o número de línea, nombre, precio por unidad (tocalo para cambiarlo), − cantidad +, subtotal y ×. Arriba: cliente (F3) y Venta/Presupuesto; abajo, siempre visibles: descuento (F4), TOTAL, **En espera** (F7) y **Cobrar** (F10). El último producto agregado se marca un instante. En el celular se ve un panel a la vez (botón flotante para cambiar) y cada producto del carrito ocupa dos renglones. La lógica de cobro, AFIP, cuenta corriente, ventas sin conexión y los atajos no cambiaron.

**Menú lateral.**
- Un color por área: Ventas, Presupuestos y remitos, Distribución, Mercadería, Compras y gastos, Sistema. La pantalla actual queda en blanco con letra azul.
- Remitos ya no está escondido dentro de Presupuestos.
- **Fijados**: pasá el mouse por una opción y tocá el pin para tenerla arriba (por defecto: Presupuestos, Remitos, Clientes). Cada usuario tiene los suyos.
- **Recientes**: botón del reloj, al pie.
- En computadora, al entrar a una sección el menú queda achicado (solo íconos). El botón » lo abre flotando encima de la pantalla; se cierra solo al elegir otra sección, al tocar afuera o con Esc. El botón ☰ de la barra azul ya no aparece en computadora (en el celular sigue igual, con "Menú" abajo).

## Datos técnicos

* **Seguridad (3.6)**: límite de intentos en `middlewares/limite.js`, primer ingreso en `views/pages/primer_ingreso.ejs` y pruebas en `tests/seguridad_login.test.js`.
* **Correcciones de esta versión**:
  * Los productos **en promo** ahora se cobran al precio de promo en el punto de venta, igual que en el catálogo. Antes se cobraba el precio normal.
  * El permiso de empleado **"Importar"** ahora se guarda bien.
* **Archivos nuevos**:
  * `routes/admin_sistema.routes.js`, `routes/distribucion.routes.js`, `routes/movil.routes.js`
  * `services/modulos.service.js`, `services/distribucion.service.js`
  * `middlewares/modulos.middleware.js`
  * Vistas `movil_*`, `distribucion_*` y `admin_sistema`
  * `public/css/movil.css`, `public/js/movil/*`
  * `tests/distribucion.test.js`
  * `config/clave-maestra.js` y `backend/scripts/crear-clave-maestra.js`
* **Base de datos**: solo se **agregan** cosas, nunca se borra nada.
  * Tablas `dist_pedidos` y `dist_pedido_items`.
  * Columnas opcionales en `clientes`: `lat`, `lng`, `zona`, `dias_visita`, `orden_ruta`, `lista_precio`, `notas_reparto`.
  * Se crean solas al arrancar.
* **Servicios externos gratuitos** (sin claves):
  * Mapa: Leaflet + OpenStreetMap.
  * Búsqueda de direcciones: Nominatim, como máximo 1 por segundo.
  * Escáner en iPhone: ZXing desde cdn.jsdelivr.
* **Pruebas**: `node --test` desde `backend`.


## 8. Fotos de productos desde el celular (v3.10)

**Para qué sirve:** que un empleado le saque foto a cada producto con el celular, sin poder tocar nada más.

**Cómo se habilita**
1. Ajustes → Usuarios → nuevo usuario (o editar uno que ya exista).
2. En "Qué puede usar":
   - **Solo fotos** (plantilla): el empleado entra directo a la pantalla de fotos y no puede abrir nada más del sistema.
   - O sumarle la casilla **Fotos de productos** a un cajero: sigue vendiendo como siempre y además le aparece "Fotos de productos" en el menú y en el inicio del celular.

**Cómo se usa (empleado)**
- Arriba dice cuántas fotos faltan. La lista muestra primero los productos sin foto.
- Buscar por nombre o tocar el botón de código de barras y escanear el producto.
- Tocar el producto → **Sacar foto** (abre la cámara) o **Galería** → revisar (se puede girar) → **Guardar foto** → **Siguiente**.
- La foto se achica sola para que cargue rápido. Se publica al toque.

**Qué ve y qué no**
- Ve solo nombre, código y la foto. No ve precios, costos ni stock.
- No puede cambiar nombre, precio ni stock, ni vender, ni borrar fotos: el servidor se lo rechaza.

**Control (administrador)**
- En la pantalla de fotos, pestaña **Cargadas**: quién cargó cada foto y a qué hora (hoy, 7 o 30 días).
- **Deshacer**: vuelve la foto que había antes, o deja el producto sin foto si no tenía.

**Cambio de seguridad que viene con esta versión:** crear, editar o borrar productos ahora exige el permiso **Inventario** también en el servidor (antes un usuario sin Inventario podía hacerlo llamando directo al sistema, aunque no viera la pantalla). Los que ya tienen Inventario y el administrador siguen igual.


## 9. Cobro del abono y Central AxSoft (v3.11)

**Qué es:** cada comercio ve su abono en **Mi plan AxSoft** y le llegan avisos al celular. Vos ves y confirmás todos los pagos desde la **Central AxSoft**, en tu celular. Solo transferencia: sin tarjeta y sin comisiones.

### Una sola vez: activar tu Central
1. Entrá a **TU sistema** (no al de un cliente): `https://TU-SISTEMA/admin/sistema` con la clave maestra.
2. En **Abono AxSoft**, tocá *"Este es mi sistema: usarlo como Central AxSoft"* y después **Abrir la Central**.
3. En la pestaña **Datos de cobro**, cargá alias, CVU/CBU, titular y banco. Es lo que ven tus clientes.
4. En el celular, abrí `https://TU-SISTEMA/central`, agregala a la pantalla de inicio (iPhone: Compartir → Agregar a inicio; Android: menú → Instalar app) y tocá la **campanita** para recibir un aviso cada vez que un cliente diga que pagó.

### Por cada cliente
1. En la Central, **+ Nuevo cliente**: nombre, dirección de su sistema, abono y primer vencimiento.
2. Te muestra un **código de conexión** (empieza con `AXC1.`). Copialo.
3. Entrá a `https://CLIENTE/admin/sistema` con la clave maestra. En **Abono AxSoft**, pegá el código y tocá **Conectar**. Listo: no se toca el `.env`.
   - Si perdés el código: en la ficha del cliente, **Nuevo código** (el anterior deja de andar).

### Lo que pasa después, solo
- **El día de pago lo elige el cliente**, una sola vez, en Mi plan (del 1 al 28). Después solo vos lo cambiás, desde su ficha en la Central.
- **El monto tiene centavos de código**: el cliente 7 transfiere $25.000,07. Así sabés de quién es cada transferencia.
- **Notificaciones al celular del dueño:** 3 días antes, el día del vencimiento, al día siguiente y a los 3 días de vencido. Se mandan entre las 9 y las 21 y nunca se repiten.
  - Al entrar a la app desde el celular, le aparece un cartel **"Activá las notificaciones"**.
  - **iPhone:** solo funciona con el sistema agregado a la pantalla de inicio (iOS 16.4 o más nuevo).
- **Franja de respaldo:** arriba de las pantallas, solo para el administrador (nunca en Ventas). Roja y fija si está vencido.
- **Nunca se bloquea la caja.**

### Cuando un cliente paga
- Toca **Ya transferí** (el comprobante es opcional). Te llega la notificación y queda en **Para revisar**.
- Fijate que la plata haya entrado y tocá **Confirmar pago**: el vencimiento pasa al mes siguiente y se le van los avisos.
- Si te paga sin avisar: en su ficha, **Registrar pago**.

### Probar
- En el `/admin/sistema` de un cliente: **Probar conexión**.
- En Mi plan: **Mandar una de prueba** (llega al celular).
