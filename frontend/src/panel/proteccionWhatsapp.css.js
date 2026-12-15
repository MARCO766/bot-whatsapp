export const proteccionStyles = `
.panelDash .protCard {
  margin-top: 18px;
  padding: 8px 22px 18px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 22px;
  background: rgba(15, 23, 42, 0.78);
  box-shadow: 0 18px 40px rgba(2, 6, 23, 0.22);
}

.panelDash .protHead {
  display: flex;
  align-items: center;
  min-height: 64px;
}

.panelDash .protHead h2 {
  margin: 0;
  color: #f1f5f9;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.panelDash .protEmpty {
  padding: 4px 0 10px;
}

.panelDash .protEmpty strong {
  display: block;
  color: #f8fafc;
  font-size: 15px;
  font-weight: 650;
}

.panelDash .protEmpty p,
.panelDash .protHint {
  margin: 6px 0 0;
  color: #94a3b8;
  font-size: 13px;
  line-height: 1.45;
}

.panelDash .protError {
  margin: 0 0 12px;
  color: #fecaca;
  font-size: 14px;
  line-height: 1.45;
}

.panelDash .protList {
  list-style: none;
  margin: 0;
  padding: 0;
}

.panelDash .protRow {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 16px 0;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
}

.panelDash .protRow strong {
  display: block;
  color: #f8fafc;
  font-size: 15px;
  font-weight: 650;
}

.panelDash .protMeta {
  margin: 4px 0 0;
  color: #94a3b8;
  font-size: 13px;
  line-height: 1.45;
}

.panelDash .protPermiso {
  color: #fde68a;
}

.panelDash .protButton {
  margin-top: 12px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.45);
  color: #e2e8f0;
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}

.panelDash .protButton:disabled {
  opacity: 0.55;
  cursor: default;
}

.panelDash .protPill {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px 0 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 650;
  white-space: nowrap;
}

.panelDash .protPill::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.panelDash .protPill.green {
  color: #86efac;
  background: rgba(34, 197, 94, 0.12);
  border-color: rgba(34, 197, 94, 0.28);
}

.panelDash .protPill.yellow {
  color: #fde68a;
  background: rgba(234, 179, 8, 0.14);
  border-color: rgba(234, 179, 8, 0.32);
}

.panelDash .protPill.red {
  color: #fca5a5;
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.32);
}

.panelDash .protPill.unknown {
  color: #cbd5e1;
  background: rgba(148, 163, 184, 0.1);
  border-color: rgba(148, 163, 184, 0.24);
}

.panelDash .protAlerts {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
}

.panelDash .protAlerts h3 {
  margin: 0 0 8px;
  color: #e2e8f0;
  font-size: 13px;
  font-weight: 650;
}

.panelDash .protAlerts ul {
  list-style: none;
  margin: 0;
  padding: 0;
}

.panelDash .protAlerts li {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  color: #cbd5e1;
  font-size: 13px;
}

.panelDash .protAlerts li span {
  color: #94a3b8;
}

@media (max-width: 720px) {
  .panelDash .protCard {
    padding-right: 16px;
    padding-left: 16px;
  }

  .panelDash .protRow,
  .panelDash .protAlerts li {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }
}
`;
