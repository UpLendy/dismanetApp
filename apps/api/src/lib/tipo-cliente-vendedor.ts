import { Prisma, Rol } from "../generated/prisma/client.ts";
import type { ContextoPeticion } from "../plugins/contexto.ts";

type ClienteEmpresa = Prisma.TransactionClient;

export type ResultadoTipoClienteParaContexto = { tipo: "ok"; id: string } | { tipo: "sin_marca" };

/**
 * R4 — un VENDEDOR es un revendedor externo: siempre compra al tipo de
 * cliente marcado `paraVendedor = true` de su empresa, nunca al que pida la
 * petición. Para EMPLEADO y ADMIN, `idSolicitado` pasa sin tocar.
 *
 * No se resuelve por nombre ("Revendedor"): un ADMIN puede renombrar ese
 * tipo desde Configuración, y el nombre no es lo que lo identifica — la
 * bandera `paraVendedor` sí (ver CLAUDE.md R1 y schema.prisma, TipoCliente).
 *
 * Si la empresa no tiene ningún tipo marcado, devuelve `{ tipo: "sin_marca" }`
 * en vez de caer a cualquier otro tipo en silencio: el llamador debe
 * responder 409, nunca vender a un precio que no es el de revendedor.
 */
export async function tipoClienteParaContexto(
  cliente: ClienteEmpresa,
  contexto: ContextoPeticion,
  idSolicitado: string,
): Promise<ResultadoTipoClienteParaContexto> {
  if (contexto.rol !== Rol.VENDEDOR) return { tipo: "ok", id: idSolicitado };

  const marcado = await cliente.tipoCliente.findFirst({
    where: { paraVendedor: true, activo: true },
    select: { id: true },
  });

  if (!marcado) return { tipo: "sin_marca" };
  return { tipo: "ok", id: marcado.id };
}
