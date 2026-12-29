# App de Android

La misma pantalla de la web, dentro de una app, con el motor de video de Android (Media3) en vez del navegador.

| Archivo | Qué tiene |
| --- | --- |
| `app/build.gradle.kts` | Compilación. Copia la pantalla de la raíz del repositorio, así los cambios de `app.js`, `index.html` y `calc.js` llegan a las dos versiones |
| `app/src/main/web/nativo.js` | Le da a `app.js`, con funciones de Android, lo que en la web pone Chrome |
| `app/src/main/web/video.js` y `store.js` | Reemplazan a los de la web. Tienen que exportar las mismas funciones |
| `MainActivity.kt` | Ventana, selectores, guardado en la galería, compartir |
| `Motor.kt` | Compresión |
| `X264.kt` | El compresor x264, presentado a Media3 como un codificador más |
| `x264/` | Enlace con x264, cómo compilarlo y su licencia |
| `Revision.kt` | Búsqueda de videos dañados antes de comprimir |
| `Trabajo.kt` | Notificación con el progreso. Si la pantalla se apaga o se sale de la app, evita que Android la frene |

## Máxima compresión (x264)

«Máxima compresión» usa x264, el compresor de FFShare, con el procesador en vez del chip de video. Tarda más, pero con el mismo peso se ve mejor. Mantiene pareja la calidad (CRF 25) y el peso sale del video, con un tope del 85 % del original o del peso máximo elegido.

Va en modo `veryfast`: en las pruebas ahorró casi lo mismo que `medium`, que es el de FFShare, y tardó la mitad. Solo aparece en celulares de 64 bits.

La biblioteca ya está compilada en `app/src/main/jniLibs`. Para rehacerla hace falta el NDK 28 y el código de x264, que se baja de `http://archive.ubuntu.com/ubuntu/pool/universe/x/x264/x264_0.165.3223+git20250910.0480cb0.orig.tar.xz` (SHA-256 `de68ca43d0c6e09baeb86a38ed5cde86b0a84a21d6babcc569804201dc9df133`):

```sh
ANDROID_NDK_HOME=... android/x264/compilar.sh carpeta-de-x264          # celulares
ANDROID_NDK_HOME=... android/x264/compilar.sh carpeta-de-x264 x86_64   # simulador, no se sube
```

x264 tiene licencia GPL (`x264/COPYING`). Quien reparta la APK tiene que ofrecer también el código de la app bajo esa licencia.

## Compilar

Con el SDK de Android instalado y `ANDROID_HOME` configurado:

```sh
cd android && gradle assembleDebug   # app/build/outputs/apk/debug/
```

Para la versión final, `COMPRESOR_CLAVE` (ruta del archivo `.jks`) y `COMPRESOR_CLAVE_PASS`, y después `gradle assembleRelease`. La clave no está en el repositorio. Si se firma con otra, hay que desinstalar la app para poder actualizarla. En cada versión nueva hay que subir `versionCode`.
