# CLAUDE.md — Reglas del proyecto

Sistema Interno de Gestión — MVP del módulo de ventas. Plataforma multi-empresa.

La especificación completa está en `PRD-MVP-Ventas.md`. **Léela antes de escribir código.** Si algo no está ahí, no está en el alcance: pregunta antes de construirlo.

---

## Stack

- **Runtime:** Bun · **API:** Elysia.js · **ORM:** Prisma 7 · **BD:** PostgreSQL 16+
- **Frontend:** Next.js (App Router) + TypeScript + Tailwind + shadcn/ui
- **Cliente de API:** Eden Treaty · **Auth:** `@elysiajs/jwt` + Argon2id
- **Validación:** esquemas TypeBox de Elysia en cada endpoint

```
apps/api     Elysia + Prisma
apps/web     Next.js
packages/shared   tipos y constantes compartidos
```

---

## Reglas no negociables

### R1 — Aislamiento entre empresas

Ninguna consulta a una tabla con `empresaId` se ejecuta sin filtrar por la empresa del usuario autenticado.

Se implementa con una **extensión de Prisma Client** (`$extends`) que:
- inyecta `where: { empresaId }` en `findMany`, `findFirst`, `findUnique`, `update`, `updateMany`, `delete`, `deleteMany`, `count` y `aggregate`
- inyecta `data.empresaId` en `create` y `createMany`

El cliente Prisma sin extender (`prismaRaw`) solo se usa en el seed y en el login, antes de conocer la empresa. **Nunca en un handler de negocio.**

Si escribes un query que necesita saltarse la extensión, para y consulta primero.

**Cobertura por operación, no solo por modelo.** La extensión debe cubrir *todas* las operaciones de Prisma sobre los modelos con `empresaId`, no solo las que ya se usaron. Una operación no envuelta es una fuga silenciosa: funciona, devuelve datos, y devuelve los de todas las empresas.

Operaciones que deben estar cubiertas o bloqueadas explícitamente: `findUnique`, `findUniqueOrThrow`, `findFirst`, `findFirstOrThrow`, `findMany`, `create`, `createMany`, `createManyAndReturn`, `update`, `updateMany`, `updateManyAndReturn`, `upsert`, `delete`, `deleteMany`, `count`, `aggregate`, `groupBy`.

`upsert` no se puede filtrar de forma segura, porque su `where` exige un selector único y no siempre admite `empresaId`. **Debe lanzar un error explícito** diciendo que se use `findFirst` + `create`/`update` con manejo de P2002. Es preferible un error ruidoso a un filtro silenciosamente incorrecto.

`aggregate` y `groupBy` son especialmente peligrosos: alimentan los totales del administrador. Sin filtrar, DISMANET vería sumado el dinero de otras empresas.

**Las transacciones también.** `prismaRaw.$transaction(tx => …)` entrega un `tx` sin extender: toda operación dentro de ese bloque consulta sin filtro de empresa. La transacción se abre siempre desde el cliente extendido, y el `tx` que entrega debe venir extendido con el mismo `empresaId`. Las pruebas deben ejercer las operaciones dentro de una transacción, no solo fuera.

**El SQL crudo tampoco.** `$queryRaw` y `$executeRaw` no pasan por la extensión: el `empresaId` va escrito a mano en el `WHERE`, parametrizado. Confinados a una lista blanca de archivos, con prueba que la vigile. Las variantes `Unsafe` están prohibidas.

### R2 — Asignación atómica de pantallas

La asignación ocurre dentro de una transacción de Postgres con `FOR UPDATE SKIP LOCKED`. Sin eso, dos ventas simultáneas entregan la misma pantalla.

Tres reglas:

1. **Orden determinista de bloqueo.** En una venta de paquete, recorrer las plataformas ordenadas por `plataformaId` ascendente. Sin orden fijo, dos ventas de paquetes que comparten plataformas se bloquean mutuamente.
2. **Todo o nada.** Si alguna plataforma del paquete no aporta su cupo completo, se revierte la transacción entera. Una venta de paquete nunca queda a medias.
3. **No sustituir** por "buscar pantalla libre, luego insertar la venta". Esa secuencia tiene condición de carrera aunque esté dentro de una transacción.

### R3 — Inmutabilidad del histórico

`Venta` guarda copia de `precioVenta`, `costo`, `utilidad`, `cantidadDuracion`, `unidadDuracion`, `nombreItem`, `nombreDuracion`, `nombreTipoCliente` y `mensajeGenerado`. `VentaDetalle` guarda copia de `nombrePlataforma`, `correoCuenta` y `passwordCuenta`. Todos esos campos se escriben una vez al crear la venta y **nunca se actualizan**.

Editar la plantilla de WhatsApp no cambia los mensajes de ventas ya registradas.

Anular una venta la marca con `anulada = true` y libera todas sus pantallas. No se borra ninguna venta jamás.

Las entidades de catálogo (plataformas, duraciones, tipos de cliente, paquetes, cuentas) se desactivan, no se borran: hay ventas históricas que las referencian.

**Excepción fechada — 2026-10-10, `reparar-costos-historicos.ts` (camino del dinero, punto 7).** Antes de que `CostoPlataforma` existiera, toda venta sin costo cargado se registró con `costo = "0"` — no porque el costo fuera cero, sino porque el dato todavía no existía. Eso no es un hecho histórico que R3 proteja, es un error de registro. Una vez que el cliente carga sus costos reales en la matriz de precios, `apps/api/prisma/reparar-costos-historicos.ts` corre **una sola vez**, en modo simulación por defecto (solo escribe con `--aplicar`), y:
- solo toca `Venta` con `costo = 0` — nunca una que ya tenga costo real, ni siquiera parcial;
- para `UNIDAD` recalcula desde `CostoPlataforma(plataformaId, duracionId)` de la venta; para `PAQUETE`/promoción, desde las filas `VentaDetalle` que esa venta de verdad entregó (no desde la composición actual del paquete, que puede haber cambiado);
- si el costo sigue sin poderse determinar, deja la venta intacta y la reporta;
- usa el costo de HOY como aproximación — no hay recuperación real del costo histórico, porque ese dato nunca se cargó.

Esto **no es un precedente**. Cualquier otra reescritura del histórico (de `Venta`, `VentaDetalle` o cualquier otro campo marcado inmutable arriba) se discute con el equipo antes de construirse, igual que esta.

### R4 — Permisos en el servidor

Cada endpoint valida el rol antes de ejecutar. Ocultar un botón en el frontend no es control de acceso.

En particular: ningún endpoint devuelve `costo`, `utilidad` ni `margen` cuando quien consulta tiene rol `VENDEDOR`. La exclusión se hace en el `select` de Prisma, no filtrando el objeto después.

### R5 — La disponibilidad se calcula por renglón

Una pantalla vencida **no vuelve sola** al inventario. El cliente rota las cuentas: cuando una pantalla vence, hay que cambiar la contraseña de esa cuenta en el proveedor antes de poder revenderla. Hasta que un ADMIN reinicia la cuenta (F4.11, `POST /cuentas/:id/reiniciar`), la pantalla queda retenida.

`Pantalla.liberadaEn` guarda el último momento en que se reinició la cuenta de esa pantalla (nulo = nunca). La fórmula, en una sola expresión sin ramas:

```
retenida ⟺ existe un VentaDetalle de esa pantalla, con venta no anulada,
            cuya fechaVencimiento > COALESCE(liberadaEn, -infinity)
```

De ahí se deriva un estado de tres valores — **nunca persistido, nunca un enum de Postgres, siempre calculado al leer**:

- `OCUPADA` — retenida y con ≥1 `VentaDetalle` vigente ahora mismo.
- `POR_REINICIAR` — retenida pero sin ninguno vigente: venció y nadie ha reiniciado la cuenta desde entonces.
- `LIBRE` — no retenida.

**Nunca** usar `Venta.fechaVencimientoMax` para calcular disponibilidad. Ese campo existe solo para filtrar y ordenar listados.

Un combo puede tener vencimientos distintos por plataforma: "Básico 1" vendido a 30 días lleva Netflix a 28 días y Disney+ a 30. Usar el vencimiento de la venta dejaría la pantalla de Netflix bloqueada dos días de más en cada combo, que es inventario sin vender.

**Esta regla no vive en un solo lugar.** Vive en tres sitios independientes, en tres tecnologías distintas, y los tres tienen que coincidir o la pantalla se ve retenida en la interfaz y la venta la asigna igual (el bug clásico de este proyecto):

- `apps/api/src/lib/pantallas.ts` — `estadoDePantallas()`: Prisma `findMany` + `groupBy` (Prisma no permite comparar un campo del padre con uno del hijo dentro de un solo `include`).
- `apps/api/src/lib/bloqueo-pantallas.ts` — `tomarPantallasDisponibles()`: SQL crudo con `FOR UPDATE SKIP LOCKED`, porque la API de Prisma no expresa eso.
- `apps/api/src/lib/diagnostico-empresa.ts` — delega en `contarPantallasPorEstado()` de `pantallas.ts` en vez de mantener su propio `count`; no reintroducir un conteo duplicado ahí.

`apps/api/src/routes/garantias.ts` (`soloVigentes`) usa un filtro con nombre parecido pero significa otra cosa — vigencia de garantía de un renglón ya vendido, no disponibilidad de inventario — y no implementa esta regla.

Cualquier cambio a esta fórmula se aplica a los tres sitios de la lista en la misma entrega, con una prueba que ejercite los tres contra los mismos datos y verifique que coinciden.

---

## Roles

| Rol | Alcance |
|---|---|
| `SUPER_ADMIN` | Toda la plataforma. `empresaId` nulo. Puede operar dentro de cualquier empresa. |
| `ADMIN` | Su empresa completa, incluyendo cifras financieras. Puede crear una empresa nueva sin conservar acceso a ella. |
| `VENDEDOR` | Vender, ver sus propias ventas sin cifras financieras, consultar disponibilidad. |

---

## Convenciones

- **Idioma:** nombres de entidades, campos, rutas y textos de interfaz en español. Comentarios en español.
- **Dinero:** `Decimal` en Prisma, nunca `Float`. En TypeScript se maneja como string o entero de centavos, nunca como `number` flotante.
- **Fechas:** todo en UTC en la base de datos. La conversión a hora local (`America/Bogota`) se hace en el frontend.
  - Al formatear una fecha **construida** con `Date.UTC(...)`, pasar siempre `timeZone: "UTC"` a `toLocaleDateString`/`toLocaleString`. Sin eso se formatea en la zona del navegador y, en UTC-5, el día 1 retrocede al mes anterior: cinco pantallas mostraban "oct" en noviembre. Formatear un **instante real** (`new Date(iso)`) sin `timeZone` sí es correcto — no lo cambies.
  - Toda prueba de etiquetas de fecha debe forzar `process.env.TZ = "America/Bogota"`. Con `TZ=UTC` el error no se reproduce y la prueba no vale nada.
  - **Eden Treaty revive fechas por su cuenta — un campo `t.String()` del backend puede llegar al frontend como `string` o como `Date`, según el VALOR, no según el esquema.** El cliente de Eden hace su propio `JSON.parse` con un reviver que prueba cada string contra una regex de forma de fecha (ISO completo, `Date.prototype.toString()`, o `"YYYY-MM-DD"`) y, si matchea, lo convierte en `Date` — sin mirar qué tipo declaró el endpoint. `GET /ventas/ingresos-por-dia` declara `dia: t.String()`, pero como "2026-11-27" matchea esa regex, a veces llega como `Date`. Construir una fecha con una plantilla de texto sobre ese campo (`` `${d.dia}T00:00:00` ``) revienta con `RangeError: Invalid time value` en cuanto Eden decide revivirlo: el template usa el `toString()` del `Date` ("Fri Nov 27 2026 … GMT-0500"), no su valor ISO. Esto tumbó el dashboard del admin en producción (commit `7d5b52f`, revertido y rehecho). **Nunca** consumir un campo-fecha de la API con una plantilla de texto o con `.slice(0, 10)` directo; pasar siempre por `fechaIsoDeApi`/`fechaLocalDeApi` (`apps/web/lib/bogota.ts`), que aceptan ambas formas.
  - **La suite del backend no puede atrapar esta clase de bug: nunca pasa por el cliente de Eden.** Las pruebas de `apps/api` llaman las funciones/rutas directamente o con `app.handle()`, nunca a través de `@elysiajs/eden/treaty2`, así que el reviver de fechas nunca se ejecuta en esas pruebas — la suite del API puede estar 100% verde mientras el frontend real recibe un tipo distinto del que el esquema promete. Verde en `apps/api` no es evidencia de que `apps/web` reciba lo que cree.
- **Aritmética de duraciones:** usar `date-fns`. `unidad = DIAS` → `addDays`. `unidad = MESES` → `addMonths`, que recorta al último día del mes destino (31 de enero + 1 mes = 28 de febrero). No implementar la suma de meses a mano.
- **Errores:** el API responde con `{ error: { codigo, mensaje } }`. El mensaje es apto para mostrar al usuario final.
- **Restricciones únicas violadas (P2002):** con `@prisma/adapter-pg`, que es el driver de este proyecto, el nombre de la restricción **no** viaja en `error.meta.target` — esa es la forma del motor binario. Viaja en `error.meta.driverAdapterError.cause.constraint.index`. Usar siempre el helper `restriccionViolada()` de la capa de errores, que revisa ambas formas. **Nunca leer `meta.target` directamente.** Cualquier código que dependa de detectar una colisión falla en silencio si lee la forma equivocada: devuelve 500 en vez del error de negocio, y los reintentos por colisión nunca se disparan.
- **Migraciones:** una migración por entrega, con nombre descriptivo. Nunca editar una migración ya aplicada.
- **Scope de las guardas de Elysia — regla corregida, ya mordió dos veces.** Las guardas van en `local`, que es el valor por defecto: se declaran sin `as`. `global` sube hasta la raíz, y **`scoped` sube un nivel — que para un router exportado y montado sobre `app` es la app entera**. Los dos contaminan todo lo que se monte después.

  Historial: la guarda de rol de `/empresas` iba en `global` y devolvía 403 a los ADMIN en cuatro routers montados después. Más adelante, la guarda de `SIN_EMPRESA_ACTIVA` de cinco routers iba en `scoped` y tapaba el 401 real de `/perfil`, `/cuentas`, `/disponibilidad` y `/plantillas` con un 400 ajeno. Mismo mecanismo, distinta etiqueta.

  Usar `scoped` solo cuando se haya verificado a qué nivel llega y se quiera exactamente eso. Toda guarda nueva se agrega a `app-compuesta.test.ts` con el caso sin sesión, no solo el caso autenticado.
- **Pruebas de la app compuesta:** probar un router aislado con `.handle()` no detecta fugas de hooks entre routers, porque cada uno se monta solo. Todo router nuevo debe agregarse a `app-compuesta.test.ts`, que monta la app exactamente como `index.ts` y verifica que cada rol alcanza lo que le corresponde en todas las rutas. Una entrega que agrega rutas sin tocar ese archivo está incompleta.
- **Arreglar el dato no es arreglar la fuente — ya pasó tres veces.** Cuando encuentres un estado inconsistente en la base o en la pantalla, la migración o el parche que lo corrige es la mitad del trabajo. La otra mitad es apagar lo que lo produce. Antes de dar por cerrado un arreglo así, busca **todos** los lugares que pueden volver a generar ese estado: la ruta del API, el seed, `backfill-catalogo-base.ts`, el alta de empresa, y el formulario.

  Historial: la migración desactivó el TipoCliente "Promoción" pero `TIPOS_CLIENTE_POR_DEFECTO` lo seguía creando en cada empresa nueva y en cada corrida del backfill. El select ilegible en oscuro se tapó con una superficie opaca mientras el token `--secundario-suave` seguía claro para todo lo demás. El formulario de plataformas sincronizó una plantilla vacía tras crear, mientras `POST /plataformas` y el seed seguían produciendo plataformas con capacidad declarada y cero plantilla.

  La prueba que lo vigila no es "el dato quedó bien", es **"una entidad creada mañana nace bien"**.

- **Validar antes no reemplaza manejar P2002.** Comprobar que un nombre no existe y luego insertarlo es una condición de carrera: dos peticiones simultáneas pasan ambas la validación y una revienta contra la restricción. Toda ruta que inserte sobre una restricción única debe manejar además el P2002 con `restriccionViolada()`.

- **`mock.module` en Bun es global al proceso, no al archivo.** Dos archivos de prueba que mockean el mismo módulo comparten el mock: el último en cargarse gana, y un archivo que solo mockea `useRouter` deja a otro sin `useSearchParams` con un `SyntaxError` que no apunta a la causa. Todo mock de un módulo compartido debe exponer **la superficie completa** que cualquier prueba del repo use de ese módulo, no solo lo que usa el archivo que lo escribe.

- **Enteros de la misma magnitud comparados contra un umbral: el redondeo decide si la comparación es alcanzable.** Cuando dos enteros salen de la misma cantidad real y se comparan entre sí, redondear cada uno por su lado puede volver la comparación imposible de satisfacer. `duracionSegundos` redondeado hacia arriba y `segundosVistos` truncado hacia abajo hacían que un video de 5,6 s registrara duración 6 con cobertura máxima 5 — 83%, por debajo del 95% exigido, para siempre. Redondear hacia el lado que mantiene la comparación satisfacible, y probar el caso corto (donde el margen de redondeo pesa), no solo el típico.

- No ejecutar Docker en la máquina del desarrollador, ni `docker build` ni
  `docker compose`. Las imágenes las construyen los servicios remotos
  (Railway para apps/api, Netlify y Vercel para apps/web) y un build local
  no verifica nada que su log no diga igual. Acá llenó el disco dos veces
  —229 GB— y Docker Desktop lo sigue llenando con solo estar corriendo, no
  solo al construir. Para las pruebas se usa el Postgres local de Homebrew
  sobre la base dismanet_test; no toques .env ni docker-compose.yml.

- **Problema conocido, sin resolver:** en el entorno local el login rebota
  con `ORIGEN_NO_PERMITIDO` desde el proxy de Next. Por eso hoy nadie puede
  probar la app completa de punta a punta en local — solo el backend
  aislado (`bun test`, llamadas directas a los routers) y el build de
  `apps/web` sirven como verificación hasta que esto se arregle.

---

## Trampa conocida: Prisma CLI bajo Bun

El CLI de Prisma tiene problemas ejecutándose con Bun ([prisma/prisma#28805](https://github.com/prisma/prisma/issues/28805)).

Ejecutar siempre los comandos de Prisma con Node:

```bash
npx prisma migrate dev --name <nombre>
npx prisma generate
```

La aplicación sí corre con Bun. Solo el CLI va con Node.

---

## Definición de "terminado"

Una entrega está terminada cuando:

1. Corre sin errores de tipos (`tsc --noEmit` limpio en ambas apps)
2. La funcionalidad descrita se puede ejecutar de punta a punta desde la interfaz
3. Las pruebas de la entrega pasan
4. No quedan `TODO`, datos quemados ni credenciales en el código

La suite en verde no prueba que funcione de punta a punta — 696 pruebas pasando convivieron con cinco bugs reales encontrados recién al probar a mano. Por eso:

- El reporte de una entrega dice explícitamente **qué no se verificó** (navegador real, servicio externo real), en vez de dar a entender que todo se comprobó.
- La lista de archivos tocados se verifica contra `git status`, y los números de pruebas salen de una corrida real, nunca de memoria ni estimados.
- Cuando una entrega **consume** un campo que otra debe **producir**, verificar que el productor exista: F6.8 construyó el reproductor dando por hecho una duración que F6.7 nunca capturaba.
