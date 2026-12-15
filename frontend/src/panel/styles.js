export const panelStyles = `
.panelDash {
  min-height: 100%;
  width: 100%;
  color: #ececee;
  -webkit-font-smoothing: antialiased;
}

.panelDash .welcome {
  width: 100%;
  max-width: none;
}

.panelDash .eyebrow {
  margin: 0 0 10px;
  color: #8b8b96;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.panelDash h1 {
  margin: 0;
  color: #fafafa;
  font-size: 32px;
  font-weight: 600;
  letter-spacing: -0.035em;
  line-height: 1.15;
}

.panelDash .nameSkel {
  width: min(240px, 60%);
  height: 36px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
}

.panelDash .lead {
  margin: 10px 0 0;
  max-width: 46ch;
  color: #a1a1aa;
  font-size: 14px;
  line-height: 1.55;
}

.panelDash .waCard {
  margin-top: 28px;
  padding: 4px 18px 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: #101114;
  box-shadow: none;
}

.panelDash .waHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 52px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.panelDash .waHead.waHeadSolo {
  border-bottom: 0;
}

.panelDash .waHead h2 {
  margin: 0;
  color: #fafafa;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.panelDash .refresh {
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  background: transparent;
  color: #d4d4d8;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0;
  cursor: pointer;
}

.panelDash .refresh:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.04);
  color: #fafafa;
}

.panelDash .refresh:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.28);
  outline-offset: 2px;
}

.panelDash .refresh:disabled {
  opacity: 0.5;
  cursor: default;
}

.panelDash .waList {
  list-style: none;
  margin: 0;
  padding: 0;
}

.panelDash .waRow {
  padding: 12px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.panelDash .waList .waRow:last-child {
  border-bottom: 0;
}

.panelDash .waTopline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 12px;
  row-gap: 2px;
}

.panelDash .waTopline strong {
  flex: 1 1 0;
  min-width: 0;
  color: #fafafa;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.011em;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.panelDash .waPhone {
  flex: 1 0 100%;
  order: 3;
  margin: 2px 0 0;
  color: #a1a1aa;
  font-size: 13px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.panelDash .waStatus {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  order: 2;
  max-width: 100%;
}

.panelDash .pill {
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
  letter-spacing: 0.01em;
  line-height: 1;
  white-space: nowrap;
}

.panelDash .pill::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.panelDash .pill.configurada {
  color: #4ade80;
  background: rgba(34, 197, 94, 0.1);
  border-color: rgba(34, 197, 94, 0.22);
}

.panelDash .pill.sin-numero {
  color: #d4d4d8;
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}

.panelDash .pill.sin-configurar {
  color: #facc15;
  background: rgba(234, 179, 8, 0.1);
  border-color: rgba(234, 179, 8, 0.24);
}

.panelDash .waError {
  margin: 12px 0;
  color: #fca5a5;
  font-size: 13px;
  line-height: 1.45;
}

.panelDash .waSkeleton {
  padding: 12px 0 4px;
}

.panelDash .waSkeleton span {
  display: block;
  height: 44px;
  margin-bottom: 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
}

@media (max-width: 720px) {
  .panelDash h1 {
    font-size: 26px;
  }

  .panelDash .waCard {
    padding-right: 14px;
    padding-left: 14px;
  }
}

@media (max-width: 640px) {
  .panelDash .waPhone {
    order: 1;
  }

  .panelDash .waStatus {
    order: 2;
    flex: 1 0 100%;
    margin-left: 0;
    margin-top: 8px;
    justify-content: flex-start;
  }
}
`;
