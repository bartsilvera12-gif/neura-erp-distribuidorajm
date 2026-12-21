"use client";

import { useState } from "react";
import { Printer } from "lucide-react";
import ModalCaja from "@/shared/caja/ModalCaja";
import { VisorKudeNc } from "@/shared/caja/FacturaSifen";

/** Botón "Ver e imprimir Nota de Crédito (KuDE)": solo para NC aprobadas por la SET. */
export default function BotonKudeNc({
  notaCreditoId,
  estadoSifen,
}: {
  notaCreditoId: string;
  estadoSifen: string | null | undefined;
}) {
  const [abierto, setAbierto] = useState(false);
  if (estadoSifen !== "aprobado") return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setAbierto(true)}
        className="inline-flex items-center gap-2 rounded-lg bg-[#4FAEB2] px-3 py-2 text-xs font-semibold text-white hover:bg-[#3F8E91]"
      >
        <Printer className="h-4 w-4" />
        Ver e imprimir Nota de Crédito (KuDE)
      </button>
      {abierto ? (
        <ModalCaja
          titulo="Nota de crédito electrónica (KuDE)"
          onCerrar={() => setAbierto(false)}
          pie={
            <button
              type="button"
              onClick={() => setAbierto(false)}
              className="h-11 rounded-lg px-4 text-sm font-medium text-slate-600 hover:bg-slate-100"
            >
              Cerrar
            </button>
          }
        >
          <VisorKudeNc notaCreditoId={notaCreditoId} />
        </ModalCaja>
      ) : null}
    </>
  );
}
