# App de Android

La misma pantalla de la web, dentro de una app, con el motor de video de Android (Media3) en vez del navegador.

| Archivo | Qué tiene |
| --- | --- |
| `app/build.gradle.kts` | Compilación. Copia la pantalla de la raíz del repositorio, así los cambios de `app.js`, `index.html` y `calc.js` llegan a las dos versiones |
| `app/src/main/web/nativo.js` | Le da a `app.js`, con funciones de Android, lo que en la web pone Chrome |
| `app/src/main/web/video.js` y `store.js` | Reemplazan a los de la web. Tienen que exportar las mismas funciones |
| `MainActivity.kt` | Ventana, selectores, guardado en la galería, compartir |
| `Motor.kt` | Compresión |
| `Revision.kt` | Búsqueda de videos dañados antes de comprimir |
| `Trabajo.kt` | Notificación con el progreso. Si la pantalla se apaga o se sale de la app, evita que Android la frene |

## Compilar

Con el SDK de Android instalado y `ANDROID_HOME` configurado:

```sh
cd android && gradle assembleDebug   # app/build/outputs/apk/debug/
```

Para la versión final, `COMPRESOR_CLAVE` (ruta del archivo `.jks`) y `COMPRESOR_CLAVE_PASS`, y después `gradle assembleRelease`. La clave no está en el repositorio. Si se firma con otra, hay que desinstalar la app para poder actualizarla. En cada versión nueva hay que subir `versionCode`.
