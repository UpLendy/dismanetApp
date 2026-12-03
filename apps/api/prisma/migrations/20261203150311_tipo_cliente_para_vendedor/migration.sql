-- AlterTable
ALTER TABLE "TipoCliente" ADD COLUMN     "paraVendedor" BOOLEAN NOT NULL DEFAULT false;

-- Mismo patrón que 20260930010000_indices_unicos_parciales_catalogo: a lo
-- sumo un TipoCliente activo marcado como `paraVendedor` por empresa. Sin
-- este índice, dos filas marcadas en la misma empresa dejarían a
-- tipoClienteParaContexto() sin forma de elegir una sola.
CREATE UNIQUE INDEX "tipoCliente_empresaId_paraVendedor_activo_key"
  ON "TipoCliente" ("empresaId")
  WHERE "paraVendedor" = true AND "activo" = true;

-- Migración de datos: el "Revendedor" que ya existe en cada empresa queda
-- marcado como el tipo que se le fuerza a un VENDEDOR. Idempotente: no hace
-- nada si ya está marcado o si no hay fila activa con ese nombre exacto.
UPDATE "TipoCliente"
SET "paraVendedor" = true
WHERE "nombre" = 'Revendedor' AND "activo" = true;
