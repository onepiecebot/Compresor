// Guardado: base de datos chica (carpeta elegida, cola pendiente) y carpeta temporal de la app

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
export const leer = k => idb("readonly", s => s.get(k));
export const guardar = (k, x) => idb("readwrite", s => s.put(x, k));

let tmp = null;

export async function iniciarTmp() {
  try {
    const root = await navigator.storage.getDirectory();
    // Se limpia solo si no hay otra pestaña usándola
    await navigator.locks.request("rc-tmp", { ifAvailable: true }, l => l && root.removeEntry("tmp", { recursive: true }).catch(() => {}));
    navigator.locks.request("rc-tmp", { mode: "shared" }, () => new Promise(() => {}));
    if ("createWritable" in FileSystemFileHandle.prototype) tmp = await root.getDirectoryHandle("tmp", { create: true });
  } catch {}
}

// Se vuelve a abrir (o crear) la carpeta temporal por si desapareció
export async function freshTmp() {
  if (tmp) tmp = await (await navigator.storage.getDirectory()).getDirectoryHandle("tmp", { create: true });
}

// Archivo temporal nuevo, o null si este navegador no los permite (entonces se usa la memoria)
export async function nuevoTmp() {
  if (!tmp) return null;
  const name = Date.now() + ".mp4";
  return { name, handle: await tmp.getFileHandle(name, { create: true }) };
}
export const borrarTmp = name => tmp?.removeEntry(name).catch(() => {});

// No se puede leer el espacio libre: se prueba escribiendo un temporal de ese tamaño y se borra
export async function fits(bytes, seguir = () => true) {
  if (!tmp) return true;
  await freshTmp();
  const name = "probe" + Date.now(), block = new Uint8Array(8388608);
  const w = await (await tmp.getFileHandle(name, { create: true })).createWritable();
  try {
    for (let a = 0; a < bytes && seguir(); a += block.length) await w.write(a + block.length > bytes ? block.subarray(0, bytes - a) : block);
    return true;
  } catch {
    return false;
  } finally {
    await w.abort().catch(() => {});
    await borrarTmp(name);
  }
}

// Copia el video a la carpeta elegida sin pisar otro con el mismo nombre
export async function copiarA(folder, base, blob) {
  let name;
  for (let n = 1; ; n++) {
    name = base + (n > 1 ? "-" + n : "") + ".mp4";
    try {
      await folder.getFileHandle(name);
    } catch (e) {
      if (e.name === "NotFoundError") break;
      throw e;
    }
  }
  const out = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await blob.stream().pipeTo(out);
  return name;
}
