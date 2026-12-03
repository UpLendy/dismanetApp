# F3.4 — Rediseño de Vender, solo para VENDEDOR

Reintento de **F3.3** (`bcff04b`), revertida en `9cad817` el 9 de octubre
conservando la migración de `logoUrl`. Aquella entrega quedó **aprobada**; se
revirtió de `main` por otra razón. Su prompt y su registro:

```
git show bcff04b:PROMPT-F3.3-REDISENO-VENDER.md
```

Casi todo está construido. Esta entrega **recupera** lo que se puede recuperar
y solo escribe lo que cambió desde entonces.

## Parte 1 — Lo que se recupera, no se reescribe

Estas piezas son autocontenidas y siguen compilando contra el código de hoy:

```
git checkout bcff04b -- apps/web/components/ui/logo-plataforma.tsx
```

Y a mano, copiando de ese commit:

- **Los tokens de categoría** de `globals.css` (`--categoria-paquete-*`,
  `--categoria-promocion-*`, claros y oscuros, más sus `--color-*`) y la
  sección correspondiente de `DISENO.md`. Ya están contrastados y aprobados:
  **no los recalcules ni los cambies.**
- **Los dos endpoints `/opciones`** de `ventas.ts` (líneas 282 y 299 de ese
  commit) como punto de partida — con la adaptación de la Parte 2.
- **El campo de `logoUrl`** con vista previa en la pantalla de plataformas.
- **El layout de tres pasos** de `vender/page.tsx`: pastillas grandes, grilla
  de ítems con logo y disponibilidad, paso 3 con duración, celular, precio y
  VENDER. Es la referencia visual; el archivo de hoy cambió 468 líneas desde
  entonces, así que esto **se fusiona a mano, no con `git revert`**.

Dos cambios al recuperar: usa el `dialogo.tsx` que ya existe en
`components/ui/` en vez del `modal.tsx` que creó F3.3, y no toques
`--secundario-suave` ni `--secundario-texto`, que ya quedaron bien.

## Parte 2 — Lo que sí hay que escribir

### 2.1 El flujo nuevo es SOLO para VENDEDOR

EMPLEADO, ADMIN y SUPER_ADMIN siguen viendo la pantalla de hoy, sin un pixel
de diferencia: ellos tienen descuento, garantía y selector de tipo de cliente.

**No lo resuelvas con un `if` que meta un segundo layout en el archivo
actual**, que ya va en 750 líneas. Separa en un **motor compartido** (estado,
consultas, armado de renglones, envío de la venta, errores) y **dos vistas**
encima. Si mañana se arregla algo del flujo, se arregla para los dos sin
tocar dos archivos. En este proyecto el gemelo sin probar ya mordió cuatro
veces; aquí lo estaríamos creando a propósito.

### 2.2 Los `/opciones` no pueden recibir el tipo de cliente

En octubre no existía `TipoCliente.paraVendedor`. Hoy sí, y a un VENDEDOR se
le fuerza esa tarifa en las cuatro rutas de venta.

Los dos endpoints recuperados tienen que resolver el tipo con
`tipoClienteParaContexto` de `lib/tipo-cliente-vendedor.ts`, con el mismo 409
si la empresa no tiene tipo marcado. **Si aceptan un `tipoClienteId` que el
cliente controle, reabren por la puerta de atrás el agujero que se cerró esta
mañana:** pedir las opciones con el tipo "Promoción" y comprar a esa tarifa.

Y que sigan sin devolver `costo` ni `utilidad` — que el `select` no los pida.

### 2.3 El paso 3 pierde el tipo de cliente

Al forzarse, deja de ser un control: va como texto fijo, para que el vendedor
sepa a qué tarifa compra.

### 2.4 La grilla no muestra "por reiniciar"

Al VENDEDOR se le quitó ese conteo en la entrega anterior. La grilla muestra
**solo pantallas libres**. No lo reintroduzcas.

Una plataforma sin libres se muestra **deshabilitada y diciendo "sin
pantallas libres"**, no desaparece: el vendedor necesita saber que existe y
está agotada. Un ítem sin ninguna combinación con precio, igual: deshabilitado
y con el motivo, para que el callejón sin salida no exista en vez de avisarse
tarde.

## Parte 3 — Pruebas

Las de F3.3 que sigan aplicando se recuperan. Las nuevas, que son las del
riesgo nuevo:

- `GET /ventas/plataformas/:id/opciones` como VENDEDOR **mandando otro
  `tipoClienteId`**: devuelve los precios del tipo de revendedor. Es la
  importante.
- Empresa sin tipo marcado: un VENDEDOR recibe 409 en los dos endpoints.
- Un EMPLEADO y un ADMIN siguen recibiendo las opciones del tipo que pidan.
- El JSON crudo de los dos endpoints no contiene `costo` ni `utilidad`.
- Con `rol = VENDEDOR` se renderiza la vista de tres pasos; con EMPLEADO y
  ADMIN, la de hoy.
- La venta registrada desde la vista nueva manda **el mismo body** que la de
  hoy, con el tipo forzado.
- R1 en los dos endpoints.

## Lo que NO entra

Conseguir archivos de logos, cambiar la pantalla de EMPLEADO/ADMIN, tocar
precios o comisiones, y recalcular los tokens de color ya aprobados.

## Al terminar

Lista de archivos tocados **verificada contra `git status`**, pruebas antes y
después **con el número real de la corrida**, **qué quedó en el motor
compartido y qué en cada vista** (archivo y línea), y **qué piezas se
recuperaron tal cual y cuáles hubo que reescribir**, con el motivo de cada
reescritura.
