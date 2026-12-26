import VentasPorAnunciosPanel from "./VentasPorAnunciosPanel";

export default function VentasPorAnunciosSection({
  open = false,
  onToggle,
  periodo = "hoy",
  customRange = null,
  flujoId = "",
  conexionSeleccionadaId = null,
  conexionesLoading = false,
  consultaAplicada = null,
  consultaInicial = null,
  filtrosPendientes = false,
  reloadRef,
}) {
  return (
    <section
      className={`ventasAnunciosSection panelCard${open ? " is-open" : ""}`}
      aria-labelledby="ventas-anuncios-title"
    >
      <style>{sectionStyles}</style>

      <button
        type="button"
        className="ventasAnunciosDisclosure"
        aria-expanded={open}
        aria-controls="ventas-anuncios-panel"
        onClick={onToggle}
      >
        <span className="ventasAnunciosTitleBlock">
          <h2 id="ventas-anuncios-title">📣 Ventas por anuncios</h2>
          <p className="ventasAnunciosHint">
            Leads de anuncios y ventas atribuidas por ID de origen.
          </p>
        </span>
        <span className="ventasAnunciosDisclosure__chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>

      {open ? (
        <VentasPorAnunciosPanel
          periodo={periodo}
          customRange={customRange}
          flujoId={flujoId}
          conexionSeleccionadaId={conexionSeleccionadaId}
          conexionesLoading={conexionesLoading}
          consultaAplicada={consultaAplicada}
          consultaInicial={consultaInicial}
          filtrosPendientes={filtrosPendientes}
          reloadRef={reloadRef}
        />
      ) : null}
    </section>
  );
}

const sectionStyles = `
.ventasAnunciosSection {
  margin-bottom: 14px;
  padding: 14px 16px;
  border-radius: 20px;
  animation: fadeUp .35s ease both;
}
.ventasAnunciosDisclosure {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ventasAnunciosSection.is-open .ventasAnunciosDisclosure {
  margin: 0 0 12px;
  padding: 0 0 12px;
  border-bottom: 1px solid rgba(148,163,184,.08);
}
.ventasAnunciosTitleBlock {
  min-width: 0;
  flex: 1 1 220px;
}
.ventasAnunciosSection .ventasAnunciosDisclosure h2 {
  margin: 0 0 3px;
  font-size: 20px;
  font-weight: 900;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.ventasAnunciosHint {
  margin: 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.35;
}
.ventasAnunciosDisclosure__chevron {
  flex: 0 0 auto;
  color: #67e8f9;
  font-size: 16px;
  font-weight: 900;
}
.ventasAnunciosKpiGrid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-bottom: 12px;
}
.ventasAnunciosSection .ventasAnunciosKpi {
  min-height: 0;
  padding: 10px 12px;
  border-radius: 14px;
}
.ventasAnunciosKpi .cardTop {
  margin-bottom: 0;
  justify-content: space-between;
  align-items: center;
}
.ventasAnunciosKpi .icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  font-size: 14px;
}
.ventasAnunciosKpiTitle {
  font-size: 11px;
  font-weight: 800;
  color: #cbd5e1;
  letter-spacing: 0.02em;
}
.ventasAnunciosKpi p.ventasAnunciosValor,
.ventasAnunciosValor {
  margin: 8px 0 0;
  font-size: 18px;
  font-weight: 900;
  line-height: 1.2;
  color: #e2e8f0;
}
.ventasAnunciosAviso,
.ventasAnunciosAvisoSecundario,
.ventasAnunciosHora {
  margin: 0 0 10px;
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.45;
}
.ventasAnunciosAviso {
  padding: 8px 10px;
  border-radius: 12px;
  background: rgba(251,191,36,.08);
  border: 1px solid rgba(251,191,36,.22);
  color: #fde68a;
  font-weight: 700;
}
.ventasAnunciosAvisoSecundario,
.ventasAnunciosHora {
  color: #94a3b8;
}
.ventasAnunciosEstado {
  margin: 0 0 12px;
  padding: 14px 12px;
  border-radius: 14px;
  background: rgba(255,255,255,.04);
  border: 1px solid rgba(148,163,184,.12);
  color: #e2e8f0;
}
.ventasAnunciosEstado p {
  margin: 6px 0 10px;
  color: #94a3b8;
  font-size: 12px;
}
.ventasAnunciosEstadoWarn {
  border-color: rgba(251,191,36,.28);
}
.ventasAnunciosMonedas {
  margin-top: 8px;
  display: grid;
  gap: 4px;
}
.ventasAnunciosMonedaFila {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: #e2e8f0;
  font-size: 13px;
  font-weight: 800;
}
.ventasAnunciosSinLinea {
  margin: 0 0 12px;
  padding: 12px;
  border-radius: 16px;
  background: rgba(255,255,255,.035);
  border: 1px solid rgba(148,163,184,.12);
}
.ventasAnunciosSinLinea h3 {
  margin: 0 0 4px;
  font-size: 14px;
}
.ventasAnunciosSinLinea p {
  margin: 0 0 8px;
  color: #94a3b8;
  font-size: 12px;
}
.ventasAnunciosSinLineaGrid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.ventasAnunciosSinLineaGrid span {
  display: block;
  color: #94a3b8;
  font-size: 11px;
}
.ventasAnunciosSinLineaGrid strong {
  display: block;
  margin-top: 2px;
  font-size: 16px;
}
.ventasAnunciosPager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
  color: #94a3b8;
  font-size: 12px;
}
.ventasAnunciosKpiChip {
  display: inline-flex;
  align-items: center;
  margin-top: 6px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  color: #94a3b8;
  background: rgba(255,255,255,.06);
  border: 1px solid rgba(148,163,184,.1);
  line-height: 1.3;
}
.ventasAnunciosTableBlock {
  padding: 12px;
  border-radius: 16px;
  background: linear-gradient(160deg, rgba(255,255,255,.045), rgba(15,23,42,.35));
  border: 1px solid rgba(148,163,184,.12);
}
.ventasAnunciosAccordion {
  display: grid;
  gap: 8px;
}
.ventasAnunciosGrupo {
  border-radius: 12px;
  border: 1px solid rgba(148,163,184,.12);
  background: rgba(255,255,255,.03);
  overflow: hidden;
}
.ventasAnunciosGrupoToggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ventasAnunciosGrupoToggle strong {
  display: block;
  color: #e2e8f0;
  font-size: 13px;
}
.ventasAnunciosGrupoToggle small {
  display: block;
  margin-top: 2px;
  color: #94a3b8;
  font-size: 11px;
}
.ventasAnunciosGrupoBody {
  padding: 0 10px 10px;
}
.ventasAnunciosCompartido {
  display: block;
  margin-top: 2px;
  color: #94a3b8;
  font-size: 11px;
}
.ventasAnunciosTableHead {
  margin-bottom: 8px;
}
.ventasAnunciosTableHead h3 {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 900;
}
.ventasAnunciosTableHead p {
  margin: 0;
  color: #94a3b8;
  font-size: 11px;
  line-height: 1.3;
}
.ventasAnunciosTableWrap {
  overflow-x: auto;
  border-radius: 12px;
  border: 1px solid rgba(148,163,184,.12);
}
.ventasAnunciosTable {
  width: 100%;
  min-width: 420px;
  border-collapse: collapse;
  font-size: 12px;
}
.ventasAnunciosTable th {
  text-align: left;
  padding: 8px 10px;
  color: #64748b;
  font-size: 10px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .04em;
  background: rgba(255,255,255,.03);
  white-space: nowrap;
}
.ventasAnunciosTable td {
  padding: 8px 10px;
  border-top: 1px solid rgba(148,163,184,.08);
  color: #cbd5e1;
  vertical-align: top;
}
.ventasAnunciosEmpty {
  text-align: center;
  padding: 20px 12px;
  color: #94a3b8;
}
.ventasAnunciosEmpty strong {
  display: block;
  color: #e2e8f0;
  margin-bottom: 6px;
  font-size: 13px;
}
.ventasAnunciosEmpty p {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
}
@media (max-width: 760px) {
  .ventasAnunciosKpiGrid,
  .ventasAnunciosSinLineaGrid { grid-template-columns: 1fr; }
  .ventasAnunciosDisclosure h2 { font-size: 18px; }
}
`;
