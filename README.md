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
| `calidad.js` | Cálculos de la calidad automática: dificultad de una escena y parecido con el original |
| `store.js` | Carpeta temporal, carpeta elegida y cola guardada |
| `sw.js` | Uso sin internet |
| `icon.svg` | Original del ícono; de ahí salen `icon-192.png` e `icon-512.png` |
| `lib/` | Mediabunny 1.25.0, licencia MPL-2.0 |
| `tests/` | Pruebas de `calc.js` y `calidad.js` |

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

Si el celular lo permite, «Más liviano» y «Mejor calidad» salen en H.265. Telegram y otras apps lo convierten a H.264 al mandarlo como video, y ahí el peso sube. Las dos opciones «Compatible» ya salen en H.264, con los verticales girados de verdad y sin marca de rotación, para que Telegram las mande con su peso real en 1080p y 720p.

## Cómo elige el peso

1. Calcula un bitrate según la resolución, sin pasar del 64 % del original ni del peso máximo elegido.
2. Prueba con 6 segundos del medio del video. Si no reduce lo suficiente, repite con la mitad y con el 30 % del bitrate.
3. «Más liviano» usa solo el 70 % de ese bitrate.
4. Nunca baja la resolución elegida. Si no entra en el peso máximo, avisa antes de comprimir.

### Compatible automático

Fija la calidad y deja que el peso cambie según el video, como el CRF de x264. El codificador de Android no ofrece ese modo desde el navegador, así que se imita:

1. Mira hasta 40 momentos del video y mide qué tan difícil es cada uno (movimiento y detalle).
2. Comprime 3 segundos de dos a cuatro escenas, los compara con el original (SSIM) y busca el bitrate que llega al objetivo.
3. Usa ese bitrate en todo el video, sin pasar del 64 % del original ni del peso máximo.

Se probó repartir el bitrate por escena: con el mismo peso mejoraba muy poco y obligaba a reconfigurar el codificador en plena compresión. También x264 en WebAssembly: unos 4 cuadros por segundo en 1080p.
