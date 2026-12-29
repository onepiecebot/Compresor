# Recorta y comprime

App web para recortar, girar, dividir y comprimir videos en el celular. Todo se procesa en el dispositivo: los videos no se suben a ningún lado. Se puede instalar y funciona sin internet después de abrirla una vez.

Necesita un navegador con WebCodecs, por ejemplo Chrome actualizado en Android.

## Archivos

| Archivo | Qué tiene |
| --- | --- |
| `index.html` | Estructura y estilos |
| `app.js` | Pantalla y cola de videos |
| `video.js` | Revisión y compresión, con el motor Mediabunny |
| `calc.js` | Cálculos de bitrate, encuadre y división, sin pantalla ni archivos |
| `store.js` | Carpeta temporal, carpeta elegida y cola guardada |
| `sw.js` | Uso sin internet |
| `lib/` | Mediabunny 1.25.0, licencia MPL-2.0 |
| `tests/` | Pruebas de `calc.js` |

No hay paso de compilación. Para publicarla, sube **todos** los archivos, incluida la carpeta `lib/`.

## Probarla en la computadora

```sh
python3 -m http.server 8000   # y abrir http://localhost:8000
npm test                      # pruebas de los cálculos, con Node 22 o más nuevo; no instala nada
```

No funciona abriendo `index.html` con doble clic: necesita un servidor.

## Al hacer cambios

- Si agregas un archivo a la app, súmalo a la lista `APP` de `sw.js`. Si no, falta sin internet.
- Para actualizar Mediabunny, reemplaza el archivo de `lib/` y cambia la versión en su nombre, en `video.js` y en `sw.js`.

## Calidades

Si el celular lo permite, «Más liviano» y «Mejor calidad» salen en H.265. Telegram y otras apps lo convierten a H.264 al mandarlo como video, y ahí el peso sube. Las dos opciones «Compatible» ya salen en H.264 y Telegram las manda con su peso real, salvo los videos con marca de rotación (los verticales de celular), que igual recomprime.

## Cómo elige el peso

1. Calcula un bitrate según la resolución, sin pasar del 64 % del original ni del peso máximo elegido.
2. Prueba con 6 segundos del medio del video. Si no reduce lo suficiente, repite con la mitad y con el 30 % del bitrate.
3. Las opciones livianas usan solo una parte de ese bitrate: «Más liviano» el 70 % y «Compatible más liviano» el 60 %.
4. Nunca baja la resolución elegida. Si no entra en el peso máximo, avisa antes de comprimir.
