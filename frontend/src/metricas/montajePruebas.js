import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const aqui = dirname(fileURLToPath(import.meta.url));
const frontendRoot = join(aqui, "../..");
const socketMock = join(aqui, "socketPrueba.js");

export function instalarDomMinimo() {
  class Nodo {
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.childNodes = [];
      this.parentNode = null;
      this.ownerDocument = null;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const index = this.parentNode.childNodes.indexOf(this);
      return this.parentNode.childNodes[index + 1] || null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const index = this.childNodes.indexOf(ref);
      child.parentNode = this;
      this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child);
      return child;
    }
    removeChild(child) {
      const index = this.childNodes.indexOf(child);
      if (index >= 0) this.childNodes.splice(index, 1);
      child.parentNode = null;
      return child;
    }
    contains(other) {
      let actual = other;
      while (actual) {
        if (actual === this) return true;
        actual = actual.parentNode;
      }
      return false;
    }
  }

  class Texto extends Nodo {
    constructor(data) {
      super(3, "#text");
      this.nodeValue = data;
      this.data = data;
    }
    get textContent() {
      return this.nodeValue;
    }
    set textContent(value) {
      this.nodeValue = String(value);
      this.data = this.nodeValue;
    }
  }

  class Elemento extends Nodo {
    constructor(tag) {
      super(1, String(tag).toUpperCase());
      this.tagName = this.nodeName;
      this.attributes = {};
      this.style = {};
      this.listeners = {};
      this.namespaceURI = "http://www.w3.org/1999/xhtml";
      this.value = "";
      this.disabled = false;
      this.checked = false;
      this.selected = false;
      this.multiple = false;
    }
    get options() {
      return this.childNodes.filter((child) => child.tagName === "OPTION");
    }
    get textContent() {
      return this.childNodes.map((child) => child.textContent || "").join("");
    }
    set textContent(value) {
      this.childNodes.forEach((child) => {
        child.parentNode = null;
      });
      this.childNodes = [];
      if (value) this.appendChild(this.ownerDocument.createTextNode(String(value)));
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === "value") this.value = String(value);
      if (name === "disabled") this.disabled = true;
    }
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name)
        ? this.attributes[name]
        : null;
    }
    removeAttribute(name) {
      delete this.attributes[name];
      if (name === "disabled") this.disabled = false;
    }
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name);
    }
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    }
    removeEventListener(type, handler) {
      this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler);
    }
    dispatchEvent(event) {
      event.target ||= this;
      let actual = this;
      while (actual) {
        event.currentTarget = actual;
        for (const handler of actual.listeners?.[event.type] || []) handler(event);
        if (event.cancelBubble) break;
        actual = actual.parentNode;
      }
      return !event.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(crearEvento("click", this));
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    blur() {}
  }

  function crearEvento(type, target, extra = {}) {
    return {
      type,
      target,
      bubbles: true,
      cancelBubble: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.cancelBubble = true;
      },
      ...extra,
    };
  }

  const documento = {
    nodeType: 9,
    oninput() {},
    createElement(tag) {
      const el = new Elemento(tag);
      el.ownerDocument = documento;
      return el;
    },
    createElementNS(_ns, tag) {
      return documento.createElement(tag);
    },
    createTextNode(data) {
      const node = new Texto(data);
      node.ownerDocument = documento;
      return node;
    },
    createComment(data) {
      const node = new Nodo(8, "#comment");
      node.nodeValue = data;
      node.textContent = "";
      node.ownerDocument = documento;
      node.listeners = {};
      node.addEventListener = () => {};
      node.removeEventListener = () => {};
      return node;
    },
    getElementById(id) {
      let found = null;
      recorrer(documento.body, (node) => {
        if (!found && node.getAttribute?.("id") === id) found = node;
      });
      return found;
    },
    listeners: {},
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    },
    removeEventListener(type, handler) {
      this.listeners[type] = (this.listeners[type] || []).filter((item) => item !== handler);
    },
    dispatchEvent(event) {
      event.target ||= this;
      for (const handler of this.listeners?.[event.type] || []) handler(event);
      return !event.defaultPrevented;
    },
    documentElement: null,
    body: null,
    activeElement: null,
    defaultView: null,
  };

  documento.documentElement = documento.createElement("html");
  documento.body = documento.createElement("body");
  documento.documentElement.appendChild(documento.body);

  const ventana = {
    document: documento,
    navigator: globalThis.navigator,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {};
    },
    HTMLElement: Elemento,
    HTMLIFrameElement: class {},
    Node: Nodo,
    Element: Elemento,
    Text: Texto,
    Event: class {
      constructor(type) {
        this.type = type;
      }
      preventDefault() {}
      stopPropagation() {}
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    location: { origin: "http://metricas.prueba" },
  };
  documento.defaultView = ventana;

  globalThis.window = ventana;
  globalThis.document = documento;
  globalThis.HTMLElement = Elemento;
  globalThis.Node = Nodo;
  globalThis.Element = Elemento;
  globalThis.requestAnimationFrame = ventana.requestAnimationFrame;
  globalThis.cancelAnimationFrame = ventana.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const memoria = new Map();
  globalThis.localStorage = {
    getItem: (key) => (memoria.has(key) ? memoria.get(key) : null),
    setItem: (key, value) => memoria.set(String(key), String(value)),
    removeItem: (key) => memoria.delete(String(key)),
    clear: () => memoria.clear(),
  };

  return { documento, crearEvento };
}

export function recorrer(node, visitar) {
  if (!node) return;
  visitar(node);
  for (const child of node.childNodes || []) recorrer(child, visitar);
}

export function textoDe(node) {
  return String(node?.textContent || "");
}

export function buscarTodos(root, predicado) {
  const found = [];
  recorrer(root, (node) => {
    if (node.nodeType === 1 && predicado(node)) found.push(node);
  });
  return found;
}

export function buscarBoton(root, texto) {
  return buscarTodos(root, (node) => node.tagName === "BUTTON" && textoDe(node).includes(texto))[0] || null;
}

export async function crearCargadorVite() {
  const envDir = mkdtempSync(join(tmpdir(), "macbot-metricas-env-"));
  const server = await createServer({
    configFile: false,
    root: frontendRoot,
    envDir,
    appType: "custom",
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
    ssr: {
      external: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
      ],
    },
    plugins: [
      {
        name: "mock-socket-provider",
        enforce: "pre",
        resolveId(source) {
          if (String(source).includes("context/SocketProvider")) return socketMock;
          return null;
        },
      },
    ],
  });

  return {
    envDir,
    load(specifier) {
      return server.ssrLoadModule(specifier);
    },
    async close() {
      await server.close();
    },
  };
}

export function respuestaJson(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === "content-type" ? "application/json" : null;
      },
    },
    async json() {
      return data;
    },
  };
}

export function urlDe(input) {
  return String(input);
}

export { pathToFileURL };
