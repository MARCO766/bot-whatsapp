export const proteccionStyles = `
.panelDash .protCard {
  margin-top: 16px;
  padding: 4px 18px 14px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: #101114;
  box-shadow: none;
}

.panelDash .protHead {
  display: flex;
  align-items: center;
  min-height: 52px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.panelDash .protHead h2 {
  margin: 0;
  color: #fafafa;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.panelDash .protEmpty {
  padding: 14px 0 6px;
}

.panelDash .protEmpty strong {
  display: block;
  color: #fafafa;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.011em;
}

.panelDash .protEmpty p,
.panelDash .protHint {
  margin: 6px 0 0;
  color: #a1a1aa;
  font-size: 13px;
  line-height: 1.5;
}

.panelDash .protError {
  margin: 12px 0;
  color: #fca5a5;
  font-size: 13px;
  line-height: 1.45;
}

.panelDash .protList {
  list-style: none;
  margin: 0;
  padding: 0;
}

.panelDash .protRow {
  padding: 12px 0 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.panelDash .protList .protRow:last-child {
  border-bottom: 0;
}

.panelDash .protTopline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 12px;
  row-gap: 2px;
}

.panelDash .protTopline strong {
  flex: 1 1 0;
  min-width: 0;
  color: #fafafa;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.011em;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.panelDash .protPhone {
  flex: 1 0 100%;
  order: 3;
  margin: 2px 0 0;
  color: #a1a1aa;
  font-size: 13px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.panelDash .protStatus {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  order: 2;
  max-width: 100%;
}

.panelDash .protDetails {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  margin-top: 8px;
}

.panelDash .protMeta {
  margin: 8px 0 0;
  color: #a1a1aa;
  font-size: 12px;
  line-height: 1.45;
}

.panelDash .protDetails .protMeta {
  margin: 0;
  overflow-wrap: anywhere;
}

.panelDash .protDetails .protMeta + .protMeta::before {
  content: "·";
  margin: 0 8px;
  color: rgba(255, 255, 255, 0.22);
}

.panelDash .protPermiso {
  color: #facc15;
}

.panelDash .protButton {
  margin-top: 10px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  background: transparent;
  color: #d4d4d8;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.panelDash .protButton:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.04);
  color: #fafafa;
}

.panelDash .protButton:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.28);
  outline-offset: 2px;
}

.panelDash .protButton:disabled {
  opacity: 0.5;
  cursor: default;
}

.panelDash .protPill {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1;
  white-space: nowrap;
}

.panelDash .protPill::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.panelDash .protPill.green {
  color: #4ade80;
  background: rgba(34, 197, 94, 0.1);
  border-color: rgba(34, 197, 94, 0.22);
}

.panelDash .protPill.yellow {
  color: #facc15;
  background: rgba(234, 179, 8, 0.1);
  border-color: rgba(234, 179, 8, 0.24);
}

.panelDash .protPill.red {
  color: #f87171;
  background: rgba(239, 68, 68, 0.1);
  border-color: rgba(239, 68, 68, 0.24);
}

.panelDash .protPill.unknown {
  color: #d4d4d8;
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}

.panelDash .protAlerts {
  margin-top: 4px;
  padding-top: 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.panelDash .protAlerts h3 {
  margin: 0 0 4px;
  color: #fafafa;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.panelDash .protAlerts ul {
  list-style: none;
  margin: 0;
  padding: 0;
}

.panelDash .protAlerts li {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
  padding: 10px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  color: #e4e4e7;
  font-size: 13px;
  line-height: 1.4;
}

.panelDash .protAlerts li:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.panelDash .protAlerts li strong {
  font-weight: 600;
}

.panelDash .protAlerts li span {
  color: #a1a1aa;
  text-align: right;
}

@media (max-width: 720px) {
  .panelDash .protCard {
    padding-right: 14px;
    padding-left: 14px;
  }
}

@media (max-width: 640px) {
  .panelDash .protPhone {
    order: 1;
  }

  .panelDash .protStatus {
    order: 2;
    flex: 1 0 100%;
    margin-left: 0;
    margin-top: 8px;
    justify-content: flex-start;
  }

  .panelDash .protAlerts li {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }

  .panelDash .protAlerts li span {
    text-align: left;
  }
}
`;
