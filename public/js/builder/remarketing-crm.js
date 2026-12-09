/**
 * MacBot — Nodo Remarketing (remarketing_crm).
 * Independiente de Seguimiento CRM V2 y de Remarketing 24h.
 * La carga de archivos reutiliza POST /api/seguimiento-v2/upload-media.
 */
(function () {
  "use strict";

  const UPLOAD_ENDPOINT = "/api/seguimiento-v2/upload-media";
  const UNIDADES = ["segundos", "minutos", "horas", "dias"];
  const TIPOS = ["texto", "imagen", "video", "audio", "documento"];
  const LIMITES_MB = { imagen: 2, audio: 5, video: 15, documento: 5 };
  const EXT_BLOQUEADAS = [".exe", ".bat", ".cmd", ".js", ".sh"];

  let nodoActivo = null;
  let configActiva = null;

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function decodeHtmlJson(raw) {
    return String(raw || "")
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .trim();
  }

  function normalizarUnidad(unidad) {
    const u = String(unidad || "minutos").toLowerCase();
    if (u === "segundo" || u === "segundos" || u === "sec" || u === "s") return "segundos";
    if (u === "dia" || u === "día" || u === "dias" || u === "días") return "dias";
    if (u === "hora" || u === "horas") return "horas";
    if (UNIDADES.indexOf(u) >= 0) return u;
    return "minutos";
  }

  function normalizarTipo(tipo) {
    const t = String(tipo || "texto").toLowerCase();
    if (t === "image") return "imagen";
    if (t === "document" || t === "pdf" || t === "doc") return "documento";
    if (TIPOS.indexOf(t) >= 0) return t;
    return "texto";
  }

  function tipoToMediaType(tipo) {
    const t = normalizarTipo(tipo);
    if (t === "imagen") return "image";
    if (t === "documento") return "document";
    if (t === "video" || t === "audio") return t;
    return null;
  }

  function esTipoMedia(tipo) {
    return normalizarTipo(tipo) !== "texto";
  }

  function crearConfigDefault() {
    return {
      version: 1,
      nodeType: "remarketing_crm",
      familia: "remarketing",
      label: "Remarketing",
      cancelarSiResponde: false,
      pasos: [],
    };
  }

  function normalizarPaso(paso, index) {
    if (!paso || typeof paso !== "object") return null;
    const delay = paso.delay || {};
    const valor = parseInt(delay.valor != null ? delay.valor : paso.minutos, 10);
    const unidad = normalizarUnidad(delay.unidad || "minutos");
    const tipo = normalizarTipo(paso.tipo);
    const contenido = String(paso.contenido || paso.texto || "").trim();
    const mediaUrl = String(paso.media_url || "").trim();
    const filename = String(paso.media_filename || paso.filename || "").trim();
    if (isNaN(valor) || valor <= 0) return null;

    if (tipo === "texto") {
      if (!contenido) return null;
      return {
        pasoId: String(paso.pasoId || "paso_" + (index + 1)).trim(),
        delay: { valor: valor, unidad: unidad },
        tipo: "texto",
        contenido: contenido,
      };
    }

    if (!mediaUrl) return null;
    const out = {
      pasoId: String(paso.pasoId || "paso_" + (index + 1)).trim(),
      delay: { valor: valor, unidad: unidad },
      tipo: tipo,
      contenido: contenido,
      media_url: mediaUrl,
      media_type: tipoToMediaType(tipo),
    };
    if (filename) out.media_filename = filename;
    return out;
  }

  function parseConfigAlmacenada(raw) {
    if (!raw || typeof raw !== "object") return crearConfigDefault();
    const pasos = Array.isArray(raw.pasos)
      ? raw.pasos.map(function (p, i) { return normalizarPaso(p, i); }).filter(Boolean)
      : [];
    return {
      version: 1,
      nodeType: "remarketing_crm",
      familia: "remarketing",
      label: "Remarketing",
      cancelarSiResponde: false,
      pasos: pasos,
    };
  }

  function clonarConfig(config) {
    const cfg = parseConfigAlmacenada(config || crearConfigDefault());
    return JSON.parse(JSON.stringify(cfg));
  }

  function leerConfigDeNodo(nodo) {
    const box = nodo && nodo.querySelector(".remarketing-crm-data");
    if (!box) return crearConfigDefault();
    try {
      const raw = decodeHtmlJson(box.value || box.textContent || "");
      if (!raw) return crearConfigDefault();
      return parseConfigAlmacenada(JSON.parse(raw));
    } catch (e) {
      console.warn("[RM_CRM_BUILDER] JSON inválido", nodo && nodo.id, e.message);
      return crearConfigDefault();
    }
  }

  function escribirJson(nodo, cfg) {
    const box = nodo && nodo.querySelector(".remarketing-crm-data");
    if (!box) return;
    const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
    box.value = json;
    box.textContent = json;
  }

  function resumenCanvas(pasos) {
    const n = (pasos || []).length;
    const count = n === 1 ? "1 paso" : n + " pasos";
    return (
      '<div class="rmcrm-canvas-compact">' +
      '<span class="rmcrm-canvas-icon" aria-hidden="true">📣</span>' +
      '<span class="rmcrm-canvas-copy">' +
      '<span class="rmcrm-canvas-label">Remarketing CRM</span>' +
      '<span class="rmcrm-canvas-count">' + esc(count) + "</span>" +
      "</span></div>"
    );
  }

  function buildNodoInnerHtml(nodoId, config) {
    const cfg = parseConfigAlmacenada(config);
    const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
    return (
      '<div class="node-actions">' +
      '<button type="button" class="edit-node rmcrm-action-btn" onclick="event.stopPropagation(); editarNodo(\'' +
      nodoId +
      '\')" aria-label="Editar">✎</button>' +
      '<button type="button" class="duplicate-node rmcrm-action-btn" onclick="event.stopPropagation(); duplicarNodo(\'' +
      nodoId +
      '\')" title="Duplicar" aria-label="Duplicar">⧉</button>' +
      '<button type="button" class="delete-node rmcrm-action-btn" onclick="event.stopPropagation(); borrarNodo(\'' +
      nodoId +
      '\')" aria-label="Eliminar">×</button>' +
      "</div>" +
      '<div class="rmcrm-shell" data-tipo="remarketing_crm">' +
      '<div class="rmcrm-canvas-content">' +
      resumenCanvas(cfg.pasos) +
      "</div>" +
      '<textarea class="remarketing-crm-data" style="display:none;">' +
      json +
      "</textarea></div>"
    );
  }

  function esNodoRemarketingCrm(nodo) {
    if (!nodo) return false;
    if (nodo.dataset && nodo.dataset.tipo === "seguimiento_crm_v2") return false;
    if (nodo.classList && (nodo.classList.contains("seguimiento-v2-node") || nodo.classList.contains("follow-node-v2"))) {
      return false;
    }
    if (nodo.classList && nodo.classList.contains("remarketing-global-node")) return false;
    return (
      (nodo.dataset && nodo.dataset.tipo === "remarketing_crm") ||
      (nodo.classList && nodo.classList.contains("remarketing-crm-node")) ||
      !!nodo.querySelector(".remarketing-crm-data")
    );
  }

  function renderNodoVisual(nodo, config) {
    if (!nodo) return null;
    const cfg = parseConfigAlmacenada(config || leerConfigDeNodo(nodo));
    nodo.dataset.tipo = "remarketing_crm";
    nodo.classList.add("remarketing-crm-node");
    nodo.classList.remove("seguimiento-v2-node", "follow-node-v2", "node-seguimiento-v2", "remarketing-global-node");
    nodo.innerHTML =
      '<div class="port in" data-nodo="' + nodo.id + '" onmousedown="iniciarConexion(event, \'' + nodo.id + '\', \'in\')"></div>' +
      buildNodoInnerHtml(nodo.id, cfg) +
      '<div class="port out" data-nodo="' + nodo.id + '" onmousedown="iniciarConexion(event, \'' + nodo.id + '\', \'out\')"></div>';
    escribirJson(nodo, cfg);
    const canvas = nodo.querySelector(".rmcrm-canvas-content");
    if (canvas) canvas.innerHTML = resumenCanvas(cfg.pasos);
    return cfg;
  }

  function crearNodoEnCanvas() {
    const canvas = document.getElementById("canvasFlujo");
    if (!canvas) {
      alert("No existe canvasFlujo");
      return null;
    }
    if (typeof nodoCount !== "number") window.nodoCount = 0;
    nodoCount += 1;
    const nodo = document.createElement("div");
    nodo.className = "node remarketing-crm-node";
    nodo.id = "nodo_" + nodoCount;
    nodo.dataset.tipo = "remarketing_crm";
    nodo.style.left = 280 + nodoCount * 40 + "px";
    nodo.style.top = 260 + nodoCount * 30 + "px";
    renderNodoVisual(nodo, crearConfigDefault());
    canvas.appendChild(nodo);
    if (typeof hacerMovible === "function") hacerMovible(nodo);
    return nodo;
  }

  function duplicarNodo(origen) {
    if (!origen || !esNodoRemarketingCrm(origen)) return null;
    const canvas = document.getElementById("canvasFlujo");
    if (!canvas) return null;
    if (nodoActivo && nodoActivo.id === origen.id) flushPanelToNode({ silent: true });
    if (typeof registrarHistorialBuilder === "function") registrarHistorialBuilder();
    if (typeof nodoCount !== "number") window.nodoCount = 0;
    nodoCount += 1;

    const cfg = clonarConfig(leerConfigDeNodo(origen));
    const left = parseFloat(origen.style.left);
    const top = parseFloat(origen.style.top);
    const nodo = document.createElement("div");
    nodo.className = "node remarketing-crm-node";
    nodo.id = "nodo_" + nodoCount;
    nodo.dataset.tipo = "remarketing_crm";
    nodo.style.left = (Number.isFinite(left) ? left : origen.offsetLeft) + 40 + "px";
    nodo.style.top = (Number.isFinite(top) ? top : origen.offsetTop) + 30 + "px";
    renderNodoVisual(nodo, cfg);
    canvas.appendChild(nodo);
    if (typeof hacerMovible === "function") hacerMovible(nodo);
    if (typeof marcarNodoSeleccionado === "function") marcarNodoSeleccionado(nodo);
    return nodo;
  }

  function refrescarNodoCargado(nodo) {
    if (!esNodoRemarketingCrm(nodo)) return;
    const config = leerConfigDeNodo(nodo);
    if (!nodo.querySelector(".rmcrm-shell")) {
      renderNodoVisual(nodo, config);
      return;
    }
    nodo.dataset.tipo = "remarketing_crm";
    nodo.classList.add("remarketing-crm-node");
    escribirJson(nodo, config);
    const canvas = nodo.querySelector(".rmcrm-canvas-content");
    if (canvas) canvas.innerHTML = resumenCanvas(config.pasos);
  }

  function obtenerConexionUpload() {
    const api = window.MacBotSeguimientoApi;
    if (api && typeof api.obtenerConexionWhatsappIdBuilderContext === "function") {
      return api.obtenerConexionWhatsappIdBuilderContext();
    }
    if (typeof window.leerConexionWhatsappIdBuilder === "function") {
      return window.leerConexionWhatsappIdBuilder();
    }
    return null;
  }

  function validarPasoBorrador(paso, index) {
    const errores = [];
    const n = index + 1;
    const valor = parseInt(paso?.delay?.valor, 10);
    const tipo = normalizarTipo(paso?.tipo);
    if (isNaN(valor) || valor < 1) errores.push("Paso " + n + ": el tiempo mínimo es 1.");
    if (tipo === "texto" && !String(paso?.contenido || "").trim()) {
      errores.push("Paso " + n + ": el mensaje no puede estar vacío.");
    }
    if (esTipoMedia(tipo) && !String(paso?.media_url || "").trim()) {
      errores.push("Paso " + n + ": sube el archivo o pega una URL.");
    }
    return errores;
  }

  function validarConfig(config) {
    const errores = [];
    (config?.pasos || []).forEach(function (paso, i) {
      errores.push.apply(errores, validarPasoBorrador(paso, i));
    });
    return errores;
  }

  function reasignarPasoIds(pasos) {
    pasos.forEach(function (p, i) { p.pasoId = "paso_" + (i + 1); });
  }

  function leerPasosDesdePanel() {
    const lista = document.getElementById("rmcrmLista");
    if (!lista || !configActiva) return;
    lista.querySelectorAll(".rmcrm-paso").forEach(function (el) {
      const index = parseInt(el.getAttribute("data-index"), 10);
      const paso = configActiva.pasos[index];
      if (!paso) return;
      const valor = parseInt(el.querySelector(".rmcrm-delay-valor")?.value, 10);
      const unidad = normalizarUnidad(el.querySelector(".rmcrm-delay-unidad")?.value);
      const tipo = normalizarTipo(el.querySelector(".rmcrm-tipo")?.value);
      paso.delay = { valor: isNaN(valor) ? paso.delay.valor : valor, unidad: unidad };
      paso.tipo = tipo;
      paso.contenido = String(el.querySelector(".rmcrm-contenido")?.value || "");
      if (tipo === "texto") {
        delete paso.media_url;
        delete paso.media_type;
        delete paso.media_filename;
        return;
      }
      paso.media_url = String(el.querySelector(".rmcrm-media-url")?.value || "").trim();
      paso.media_type = tipoToMediaType(tipo);
      const filename = String(el.querySelector(".rmcrm-filename")?.value || "").trim();
      if (filename) paso.media_filename = filename;
      else delete paso.media_filename;
    });
    configActiva.cancelarSiResponde = false;
  }

  function opciones(valores, actual) {
    return valores.map(function (v) {
      return '<option value="' + esc(v) + '"' + (v === actual ? " selected" : "") + ">" + esc(v) + "</option>";
    }).join("");
  }

  function htmlSelectorTipo(tipoActual) {
    const cards = [
      { tipo: "texto", icon: "📝", label: "TEXTO" },
      { tipo: "imagen", icon: "🖼️", label: "IMAGEN" },
      { tipo: "audio", icon: "🎵", label: "AUDIO" },
      { tipo: "video", icon: "🎬", label: "VIDEO" },
      { tipo: "documento", icon: "📁", label: "ARCHIVO" },
    ];

    return (
      '<div class="content-block-picker content-block-grid rmcrm-tipo-picker" role="group" aria-label="Tipo de contenido">' +
      cards
        .map(function (c) {
          const persistible = TIPOS.indexOf(c.tipo) >= 0;
          const activo = persistible && c.tipo === tipoActual;
          return (
            '<button type="button" class="content-block-card' +
            (activo ? " content-block-card-active active" : "") +
            '"' +
            (persistible ? ' data-tipo="' + esc(c.tipo) + '"' : "") +
            ' aria-label="' +
            esc(c.label) +
            '">' +
            '<span class="content-block-icon" aria-hidden="true">' +
            c.icon +
            "</span>" +
            '<span class="content-block-label">' +
            esc(c.label) +
            "</span></button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function extensionArchivo(filename, mediaUrl) {
    const raw = String(filename || "").trim() || String(mediaUrl || "").trim();
    const clean = raw.split("?")[0].split("#")[0];
    let base = clean.split("/").pop() || "";
    try {
      base = decodeURIComponent(base);
    } catch (e) {
      /* nombre no codificado */
    }
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return "";
    return base.slice(dot + 1).toLowerCase();
  }

  function nombreVisibleArchivo(filename, mediaUrl) {
    const name = String(filename || "").trim();
    if (name) return name;
    const raw = String(mediaUrl || "").trim();
    if (!raw) return "";
    const clean = raw.split("?")[0].split("#")[0];
    let base = clean.split("/").pop() || "";
    try {
      base = decodeURIComponent(base);
    } catch (e) {
      /* nombre no codificado */
    }
    return base;
  }

  function iconoDocumento(nombre) {
    const ext = extensionArchivo(nombre, "");
    if (ext === "pdf") return "📄";
    if (ext === "doc" || ext === "docx" || ext === "odt" || ext === "rtf") return "📝";
    if (ext === "xls" || ext === "xlsx" || ext === "csv" || ext === "ods") return "📊";
    if (ext === "ppt" || ext === "pptx" || ext === "odp") return "📽️";
    if (ext === "zip" || ext === "rar" || ext === "7z" || ext === "tar" || ext === "gz") return "🗜️";
    if (ext === "txt" || ext === "md") return "📃";
    return "📁";
  }

  function htmlVistaPreviaMedia(tipo, mediaUrl, filename) {
    const tipoNorm = normalizarTipo(tipo);
    const url = String(mediaUrl || "").trim();
    if (!esTipoMedia(tipoNorm)) return "";
    if (!url) return '<p class="rmcrm-preview-empty">Sin archivo seleccionado</p>';
    if (tipoNorm === "imagen") {
      return (
        '<div class="rmcrm-preview-frame">' +
        '<img class="rmcrm-preview-img" src="' + esc(url) + '" alt="Vista previa de la imagen" loading="lazy">' +
        "</div>"
      );
    }
    if (tipoNorm === "video") {
      return (
        '<video class="rmcrm-preview-video" src="' + esc(url) + '" controls playsinline preload="metadata"></video>'
      );
    }
    if (tipoNorm === "audio") {
      return '<audio class="rmcrm-preview-audio" src="' + esc(url) + '" controls preload="metadata"></audio>';
    }
    const nombre = nombreVisibleArchivo(filename, url);
    return (
      '<div class="rmcrm-preview-doc">' +
      '<span class="rmcrm-preview-doc-icon" aria-hidden="true">' + iconoDocumento(nombre) + "</span>" +
      '<span class="rmcrm-preview-doc-name">' + esc(nombre || "Archivo") + "</span></div>"
    );
  }

  function pintarVistaPreviaPaso(el) {
    const box = el && el.querySelector(".rmcrm-preview");
    if (!box) return;
    const tipo = el.querySelector(".rmcrm-tipo")?.value;
    const mediaUrl = el.querySelector(".rmcrm-media-url")?.value;
    const filename = el.querySelector(".rmcrm-filename")?.value;
    box.innerHTML = htmlVistaPreviaMedia(tipo, mediaUrl, filename);
  }

  function htmlPaso(paso, index) {
    const tipo = normalizarTipo(paso.tipo);
    const delay = paso.delay || { valor: 1, unidad: "minutos" };
    const media = esTipoMedia(tipo);
    return (
      '<article class="rmcrm-paso" data-index="' + index + '">' +
      '<header class="rmcrm-paso-head"><strong>Paso ' + (index + 1) + "</strong>" +
      '<button type="button" class="rmcrm-btn rmcrm-btn-danger" data-action="del">Eliminar</button></header>' +
      '<label>Espera <input class="rmcrm-delay-valor" type="number" min="1" step="1" value="' + esc(delay.valor || 1) + '">' +
      '<select class="rmcrm-delay-unidad">' + opciones(UNIDADES, normalizarUnidad(delay.unidad)) + "</select></label>" +
      htmlSelectorTipo(tipo) +
      '<select class="rmcrm-tipo" hidden aria-hidden="true" tabindex="-1">' + opciones(TIPOS, tipo) + "</select>" +
      '<label>' + (media ? "Texto que acompaña" : "Mensaje") +
      '<textarea class="rmcrm-contenido" rows="3">' + esc(paso.contenido || "") + "</textarea></label>" +
      '<div class="rmcrm-media"' + (media ? "" : ' hidden') + ">" +
      '<label>Archivo <input class="rmcrm-file" type="file"></label>' +
      '<div class="rmcrm-preview"></div>' +
      '<label class="rmcrm-field-hidden" hidden>URL <input class="rmcrm-media-url" type="url" value="' + esc(paso.media_url || "") + '" placeholder="https://"></label>' +
      '<label class="rmcrm-field-hidden rmcrm-filename-label" hidden>Nombre del archivo' +
      '<input class="rmcrm-filename" type="text" value="' + esc(paso.media_filename || "") + '"></label>' +
      '<p class="rmcrm-upload-status"></p></div></article>'
    );
  }

  function renderLista() {
    const lista = document.getElementById("rmcrmLista");
    if (!lista || !configActiva) return;
    if (!configActiva.pasos.length) {
      lista.innerHTML = '<p class="rmcrm-empty">Sin pasos. Agrega el primero.</p>';
      return;
    }
    lista.innerHTML = configActiva.pasos.map(htmlPaso).join("");
    lista.querySelectorAll(".rmcrm-paso").forEach(function (el) {
      const index = parseInt(el.getAttribute("data-index"), 10);
      el.querySelector('[data-action="del"]')?.addEventListener("click", function () {
        leerPasosDesdePanel();
        configActiva.pasos.splice(index, 1);
        reasignarPasoIds(configActiva.pasos);
        renderLista();
        refrescarPreview();
      });
      el.querySelector(".rmcrm-tipo")?.addEventListener("change", function () {
        leerPasosDesdePanel();
        renderLista();
      });
      el.querySelectorAll(".rmcrm-tipo-picker .content-block-card[data-tipo]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const select = el.querySelector(".rmcrm-tipo");
          const next = btn.getAttribute("data-tipo");
          if (!select || TIPOS.indexOf(next) < 0 || select.value === next) return;
          select.value = next;
          select.dispatchEvent(new Event("change"));
        });
      });
      el.querySelector(".rmcrm-file")?.addEventListener("change", function (ev) {
        const file = ev.target.files && ev.target.files[0];
        if (!file) return;
        leerPasosDesdePanel();
        subirArchivo(file, configActiva.pasos[index], el);
      });
      pintarVistaPreviaPaso(el);
    });
  }

  function refrescarPreview() {
    if (!nodoActivo || !configActiva) return;
    const canvas = nodoActivo.querySelector(".rmcrm-canvas-content");
    if (canvas) canvas.innerHTML = resumenCanvas(configActiva.pasos);
  }

  function subirArchivo(file, paso, el) {
    const status = el.querySelector(".rmcrm-upload-status");
    const tipo = normalizarTipo(paso.tipo);
    const max = (LIMITES_MB[tipo] || 5) * 1024 * 1024;
    const nombre = String(file.name || "").toLowerCase();
    const bloqueada = EXT_BLOQUEADAS.some(function (ext) { return nombre.endsWith(ext); });
    if (bloqueada) {
      if (status) status.textContent = "Tipo de archivo no permitido.";
      return;
    }
    if (file.size > max) {
      if (status) status.textContent = "El archivo supera el máximo de " + LIMITES_MB[tipo] + " MB.";
      return;
    }
    const conexion = obtenerConexionUpload();
    if (!conexion) {
      if (status) status.textContent = "Falta la línea de WhatsApp del flujo. Puedes pegar una URL.";
      return;
    }
    if (status) status.textContent = "Subiendo…";
    const form = new FormData();
    form.append("file", file);
    form.append("tipo", tipo);
    form.append("conexion_whatsapp_id", conexion);
    fetch(UPLOAD_ENDPOINT, { method: "POST", body: form, credentials: "same-origin" })
      .then(function (r) {
        return r.json().then(function (data) {
          if (!r.ok || !data?.publicUrl) {
            throw new Error(data?.error || "No se pudo subir el archivo");
          }
          return data;
        });
      })
      .then(function (data) {
        paso.media_url = data.publicUrl;
        paso.media_filename = data.filename || file.name;
        paso.media_type = tipoToMediaType(tipo);
        const url = el.querySelector(".rmcrm-media-url");
        const filename = el.querySelector(".rmcrm-filename");
        if (url) url.value = data.publicUrl;
        if (filename && data.filename) filename.value = data.filename;
        pintarVistaPreviaPaso(el);
        if (status) status.textContent = "Archivo listo";
      })
      .catch(function (err) {
        if (status) status.textContent = err.message || "Error al subir";
      });
  }

  function renderPanel(nodo) {
    if (!nodo) return;
    nodoActivo = nodo;
    configActiva = clonarConfig(leerConfigDeNodo(nodo));
    const contenido = document.getElementById("panelNodoContenido");
    if (!contenido) return;
    contenido.innerHTML =
      '<div class="rmcrm-panel">' +
      '<h3 class="rmcrm-title">Remarketing</h3>' +
      '<div class="rmcrm-continue">' +
      '<div class="rmcrm-continue-control">' +
      '<span class="rmcrm-switch" role="switch" aria-checked="false" aria-disabled="true" tabindex="-1" aria-labelledby="rmcrmCancelarLabel">' +
      '<span class="rmcrm-switch-thumb"></span></span>' +
      '<span class="rmcrm-lock" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="5" y="11" width="14" height="9" rx="2"></rect>' +
      '<path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg></span></div>' +
      '<div class="rmcrm-continue-copy">' +
      '<span class="rmcrm-continue-label" id="rmcrmCancelarLabel">Continuar aunque responda</span>' +
      '<span class="rmcrm-continue-hint">Bloqueado: el Remarketing continúa aunque el lead responda</span>' +
      "</div></div>" +
      '<div id="rmcrmLista"></div>' +
      '<button type="button" class="rmcrm-btn rmcrm-btn-primary" id="rmcrmAgregar">+ Agregar paso</button>' +
      '<div id="rmcrmErrores" class="rmcrm-errores"></div></div>';
    const bloqueo = contenido.querySelector(".rmcrm-continue");
    bloqueo?.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    });
    bloqueo?.addEventListener("keydown", function (ev) {
      if (ev.key === " " || ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });
    document.getElementById("rmcrmAgregar")?.addEventListener("click", function () {
      leerPasosDesdePanel();
      configActiva.pasos.push({
        pasoId: "paso_" + (configActiva.pasos.length + 1),
        delay: { valor: 1, unidad: "minutos" },
        tipo: "texto",
        contenido: "",
      });
      renderLista();
      refrescarPreview();
    });
    renderLista();
  }

  function flushPanelToNode(opts) {
    if (!nodoActivo || !configActiva) return true;
    leerPasosDesdePanel();
    const errores = validarConfig(configActiva);
    const box = document.getElementById("rmcrmErrores");
    if (errores.length) {
      if (box) box.textContent = errores.join(" ");
      if (!(opts && opts.silent)) alert("Remarketing:\n\n" + errores.join("\n"));
      return false;
    }
    if (box) box.textContent = "";
    const cfg = parseConfigAlmacenada(configActiva);
    configActiva = cfg;
    escribirJson(nodoActivo, cfg);
    refrescarPreview();
    return true;
  }

  function clearPanelActivo() {
    if (nodoActivo && configActiva) flushPanelToNode({ silent: true });
    nodoActivo = null;
    configActiva = null;
  }

  function getPersistPayload(nodo) {
    const cfg = leerConfigDeNodo(nodo);
    return {
      type: "remarketing_crm",
      data: {
        type: "remarketing_crm",
        nodeType: "remarketing_crm",
        familia: "remarketing",
        label: "Remarketing",
        version: 1,
        pasos: cfg.pasos,
        cancelarSiResponde: false,
      },
    };
  }

  window.MacBotRemarketingCrm = {
    crearConfigDefault: crearConfigDefault,
    leerConfigDeNodo: leerConfigDeNodo,
    esNodoRemarketingCrm: esNodoRemarketingCrm,
    crearNodoEnCanvas: crearNodoEnCanvas,
    duplicarNodo: duplicarNodo,
    refrescarNodoCargado: refrescarNodoCargado,
    renderPanel: renderPanel,
    flushPanelToNode: flushPanelToNode,
    clearPanelActivo: clearPanelActivo,
    getNodoActivo: function () { return nodoActivo; },
    getPersistPayload: getPersistPayload,
    clonarConfig: clonarConfig,
  };
})();
