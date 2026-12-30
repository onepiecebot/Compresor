// Solo en la app de Android. Se carga antes que app.js y le da, con funciones de Android,
// lo que en la web pone Chrome: elegir archivos y carpetas, trabajar en segundo plano, avisar y guardar
(() => {
  const espera = new Map();
  let n = 0;
  // Llama a Android (Puente en MainActivity.kt) y espera la respuesta
  const pedir = (metodo, args = {}, progreso) =>
    new Promise((ok, no) => {
      espera.set(++n, { ok, no, progreso });
      Android.llamar(n, metodo, JSON.stringify(args));
    });
  const responder = (id, tipo, x) => {
    const e = espera.get(id);
    if (!e) return;
    if (tipo === "progreso") return e.progreso?.(x);
    espera.delete(id);
    if (tipo === "ok") e.ok(x);
    else e.no(Object.assign(Error(x.message), { name: x.name }));
  };

  // Un archivo del celular. Se usa como un File, pero el contenido queda del lado de Android.
  // Los datos son propiedades comunes, para poder guardarlos en la cola; los métodos se recuperan con revivir()
  class Archivo {
    constructor(d) {
      Object.assign(this, { uri: d.uri, name: d.name, size: d.size, type: d.type || "video/mp4" });
    }
    get url() {
      return "/_archivo/" + encodeURIComponent(this.uri);
    }
    slice() {
      return this;
    }
  }
  class Referencia {
    constructor(d) {
      this.uri = d.uri;
    }
    async getFile() {
      return new Archivo(await pedir("archivo", { uri: this.uri }));
    }
    async queryPermission() {
      return "granted";
    }
  }
  class Carpeta {
    constructor(d) {
      Object.assign(this, { uri: d.uri, name: d.name });
    }
    async getDirectoryHandle() {
      return this;
    }
    async requestPermission() {
      return "granted";
    }
  }

  const crear = URL.createObjectURL.bind(URL);
  URL.createObjectURL = x => (x instanceof Archivo ? x.url : crear(x));

  window.showOpenFilePicker = async () => (await pedir("elegirVideos")).map(d => new Referencia(d));
  window.showDirectoryPicker = async () => (window.nativo.carpeta = new Carpeta(await pedir("elegirCarpeta")));

  // Las descargas (fotos, «Guardar video») van a la galería
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return click.call(this);
    const nombre = this.download, u = new URL(this.href);
    (async () => {
      if (u.pathname.startsWith("/_archivo/")) return pedir("guardar", { uri: decodeURIComponent(u.pathname.slice(10)), nombre, carpeta: "" });
      const datos = await new Promise(async ok => {
        const r = new FileReader();
        r.onload = () => ok(r.result.split(",")[1]);
        r.readAsDataURL(await (await fetch(this.href)).blob());
      });
      return pedir("guardarFoto", { datos, nombre });
    })().then(
      () => pedir("cartel", { texto: "Guardado en la galería" }),
      e => pedir("cartel", { texto: "No se pudo guardar: " + e.message }),
    );
  };

  // app.js pide «pantalla encendida» mientras trabaja. Acá además se le pide a Android que siga
  // si igual se apaga o se sale de la app
  let vivos = 0;
  Object.defineProperty(navigator, "wakeLock", {
    value: {
      request: async () => {
        await pedir("trabajar", { si: true });
        const l = { released: false };
        l.release = async () => {
          if (l.released) return;
          l.released = true;
          vivos--;
          if (!vivos) await pedir("trabajar", { si: false });
        };
        vivos++;
        return l;
      },
    },
  });

  window.Notification = { permission: "granted", requestPermission: () => pedir("permisoAvisos") };
  Object.defineProperty(navigator, "serviceWorker", {
    value: { register: async () => {}, ready: Promise.resolve({ showNotification: (titulo, o) => pedir("avisar", { titulo, texto: o.body }) }) },
  });

  // Videos compartidos desde la galería u otra app: entran como si se soltaran en la página
  const recibir = async () => {
    while (document.getElementById("files").disabled) await new Promise(ok => setTimeout(ok, 100));
    const files = (await pedir("compartidos")).map(d => Object.assign(new Archivo(d), { handle: new Referencia(d) }));
    if (files.length) dispatchEvent(Object.assign(new Event("drop", { cancelable: true }), { dataTransfer: { files } }));
  };

  // Con la pantalla negra del modo tenue también se baja el brillo de verdad
  const negra = document.getElementById("dim");
  new MutationObserver(() => pedir("tenue", { si: !negra.hidden })).observe(negra, { attributeFilter: ["hidden"] });

  window.nativo = { pedir, responder, recibir, Archivo, Referencia, Carpeta };
  recibir();
})();
