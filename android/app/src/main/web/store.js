// Versión de Android de store.js: mismas funciones, con los archivos del lado de Android
const { pedir, Referencia, Carpeta } = window.nativo;

const idb = (mode, fn) =>
  new Promise((res, rej) => {
    const o = indexedDB.open("rc", 1);
    o.onupgradeneeded = () => o.result.createObjectStore("k");
    o.onerror = rej;
    o.onsuccess = () => {
      const t = o.result.transaction("k", mode), r = fn(t.objectStore("k"));
      t.oncomplete = () => {
        o.result.close();
        res(r.result);
      };
      t.onerror = t.onabort = rej;
    };
  });
export const guardar = (k, x) => idb("readwrite", s => s.put(x, k));
export async function leer(k) {
  const x = await idb("readonly", s => s.get(k));
  // Al guardar se pierden los métodos
  if (k === "queue") return x?.map(d => ({ ...d, handle: d.handle && new Referencia(d.handle) }));
  // Sin carpeta elegida se usa la de la galería
  if (k === "dir") return (window.nativo.carpeta = new Carpeta(x || { uri: "", name: "Movies/Recorta y comprime" }));
  return x;
}

// En la galería se puede comprimir directo en el lugar final, sin copiar después: hace falta la mitad del espacio
let sinCopia = false;
export const directo = () => sinCopia && window.nativo.carpeta?.uri === "";
export const iniciarTmp = async () => (sinCopia = await pedir("limpiar"));
export const borrarTmp = uri => pedir("borrar", { uri }).catch(() => {});
export const libre = () => pedir("libre");

export async function copiarA(folder, base, blob) {
  const r = await pedir("guardar", { uri: blob.uri, nombre: base + ".mp4", carpeta: folder.uri });
  blob.guardado?.(r.uri);
  return r.name;
}
