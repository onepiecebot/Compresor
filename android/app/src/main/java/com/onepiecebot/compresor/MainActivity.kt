package com.onepiecebot.compresor

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.media3.transformer.ExportException
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.Executors

/** Muestra la pantalla de la web y le presta las funciones de Android (ver src/main/web/nativo.js). */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var motor: Motor
    private val fondo = Executors.newSingleThreadExecutor()
    private val revisiones = Executors.newSingleThreadExecutor() // aparte: una revisión larga no frena lo demás
    private var eligiendo = 0 // pedido de la página que espera un selector o un permiso
    private val compartidos = mutableListOf<Uri>()

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        actual = this
        motor = Motor(this)
        Trabajo.canales(this)
        web = WebView(this)
        web.setBackgroundColor(Color.BLACK)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.allowFileAccess = false
        // Con la app en segundo plano, la página sigue teniendo prioridad
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.webViewClient = Cliente()
        web.webChromeClient = Selector()
        web.addJavascriptInterface(Puente(), "Android")
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        setContentView(web)
        // En Android 15 y posteriores la app ocupa toda la pantalla: se deja lugar a las barras
        web.rootView.setOnApplyWindowInsetsListener { v, i ->
            @Suppress("DEPRECATION")
            v.setPadding(0, i.systemWindowInsetTop, 0, i.systemWindowInsetBottom)
            @Suppress("DEPRECATION")
            i.consumeSystemWindowInsets()
        }
        recibir(intent)
        web.loadUrl("$ORIGEN/index.html")
    }

    override fun onNewIntent(i: Intent) {
        super.onNewIntent(i)
        if (recibir(i)) js("nativo.recibir()")
    }

    @Suppress("DEPRECATION")
    private fun recibir(i: Intent): Boolean {
        when (i.action) {
            Intent.ACTION_SEND -> i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { compartidos += it }
            Intent.ACTION_SEND_MULTIPLE -> i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { compartidos += it }
            else -> return false
        }
        return true
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Atrás no cierra la app: puede estar comprimiendo
        moveTaskToBack(true)
    }

    override fun onDestroy() {
        motor.cancelar()
        stopService(Intent(this, Trabajo::class.java))
        if (actual === this) actual = null
        web.destroy()
        fondo.shutdown()
        Revision.seguir = false
        revisiones.shutdown()
        super.onDestroy()
    }

    fun js(codigo: String) = runOnUiThread { if (!isDestroyed) web.evaluateJavascript(codigo, null) }

    // ---------- Página y archivos ----------

    /** Los botones de elegir un archivo de la propia página, como la foto de la portada. */
    private var paraPagina: ValueCallback<Array<Uri>>? = null

    private inner class Selector : WebChromeClient() {
        override fun onShowFileChooser(v: WebView, listo: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
            paraPagina?.onReceiveValue(null)
            paraPagina = listo
            startActivityForResult(p.createIntent(), PAGINA)
            return true
        }
    }

    private inner class Cliente : WebViewClient() {
        // La página nunca sale de la app
        override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = !r.url.toString().startsWith("$ORIGEN/")

        override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }

        override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse {
            val ruta = r.url.path.orEmpty()
            return try {
                if (!r.url.toString().startsWith("$ORIGEN/")) return vacia()
                if (ruta.startsWith("/_archivo/")) return archivo(Uri.parse(ruta.removePrefix("/_archivo/")), r.requestHeaders)
                val tipo = when (ruta.substringAfterLast('.')) {
                    "html" -> "text/html"
                    "js" -> "text/javascript"
                    "png" -> "image/png"
                    else -> "application/octet-stream"
                }
                WebResourceResponse(tipo, "utf-8", assets.open("web$ruta"))
            } catch (e: Exception) {
                vacia()
            }
        }

        private fun vacia() = WebResourceResponse("text/plain", "utf-8", 404, "No", emptyMap(), "".byteInputStream())

        // La página pide los videos por partes. El navegador salta solo hasta la parte pedida:
        // acá se entrega el archivo desde el principio y se anuncia qué parte es
        private fun archivo(uri: Uri, pedido: Map<String, String>): WebResourceResponse {
            val f = Flujo(uri)
            val rango = pedido.entries.find { it.key.equals("range", true) }?.value?.removePrefix("bytes=")?.split("-")
            val cab = mutableMapOf("Accept-Ranges" to "bytes", "Cache-Control" to "no-store")
            val tipo = contentResolver.getType(uri) ?: if (uri.path!!.endsWith(".mp4")) "video/mp4" else "application/octet-stream"
            if (rango == null) return WebResourceResponse(tipo, null, 200, "OK", cab, f)
            val desde = rango[0].toLongOrNull() ?: 0
            val hasta = rango.getOrNull(1)?.toLongOrNull() ?: (f.largo - 1)
            cab["Content-Range"] = "bytes $desde-$hasta/${f.largo}"
            return WebResourceResponse(tipo, null, 206, "Partial Content", cab, f)
        }
    }

    /** Lectura que salta en vez de leer, para poder adelantar un video grande. */
    private inner class Flujo(uri: Uri) : InputStream() {
        private val d = contentResolver.openFileDescriptor(uri, "r") ?: throw FileNotFoundException()
        private val canal = FileInputStream(d.fileDescriptor).channel
        val largo = d.statSize

        override fun read() = ByteArray(1).let { if (read(it, 0, 1) < 1) -1 else it[0].toInt() and 255 }
        override fun read(b: ByteArray, o: Int, n: Int) = canal.read(java.nio.ByteBuffer.wrap(b, o, n))
        override fun available() = (largo - canal.position()).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()
        override fun skip(n: Long): Long {
            val antes = canal.position()
            canal.position(minOf(antes + n, largo))
            return canal.position() - antes
        }
        override fun close() = d.close()
    }

    private fun info(uri: Uri): JSONObject {
        val j = JSONObject().put("uri", uri.toString()).put("name", uri.lastPathSegment ?: "video.mp4")
        if (uri.scheme == "file") return j.put("size", File(uri.path!!).length()).put("type", "video/mp4")
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
            if (it.moveToFirst()) {
                it.getString(0)?.let { n -> j.put("name", n) }
                j.put("size", it.getLong(1))
            }
        }
        if (j.optLong("size") <= 0) contentResolver.openFileDescriptor(uri, "r")!!.use { j.put("size", it.statSize) }
        // Los que no dicen qué son se tratan como video
        return j.put("type", contentResolver.getType(uri)?.takeIf { it.startsWith("video/") } ?: "video/mp4")
    }

    // ---------- Pedidos de la página ----------

    private fun responder(id: Int, tipo: String, x: Any?) =
        js("nativo.responder($id,'$tipo',${JSONArray().put(x ?: JSONObject.NULL).toString().replace("\u2028", " ").replace("\u2029", " ")}[0])")

    private fun fallo(id: Int, e: Throwable) {
        val causas = generateSequence(e) { it.cause }.toList()
        val nombre = when {
            causas.any { it is FileNotFoundException || it is SecurityException } -> "NotFoundError"
            causas.any { it.message?.contains("ENOSPC") == true } -> "QuotaExceededError"
            // Falla el sonido y no la imagen: la pantalla pregunta si se comprime sin sonido
            e is ExportException && (e.codecInfo?.isVideo == false || e.errorCode == ExportException.ERROR_CODE_AUDIO_PROCESSING_FAILED) -> "AUDIO"
            else -> (e as? ExportException)?.errorCodeName ?: e.javaClass.simpleName
        }
        responder(id, "error", JSONObject().put("name", nombre).put("message", causas.mapNotNull { it.message }.distinct().joinToString(" / ").ifEmpty { nombre }))
    }

    private inner class Puente {
        @JavascriptInterface
        fun llamar(id: Int, metodo: String, args: String) {
            val a = JSONObject(args)
            // Lo que toca la pantalla o el motor va en el hilo principal; el resto, en segundo plano
            if (metodo in PANTALLA) runOnUiThread { intentar(id) { pantalla(id, metodo, a) } }
            else if (metodo == "dejarRevision") {
                Revision.seguir = false
                responder(id, "ok", null)
            } else if (metodo == "revisar") {
                if (!revisiones.isShutdown) revisiones.execute { intentar(id) { responder(id, "ok", Revision(this@MainActivity).revisar(Uri.parse(a.getString("uri")))) } }
            } else if (!fondo.isShutdown) fondo.execute { intentar(id) { responder(id, "ok", aparte(metodo, a)) } }
        }
    }

    private fun intentar(id: Int, f: () -> Unit) = try {
        f()
    } catch (e: Exception) {
        fallo(id, e)
    }

    private fun pantalla(id: Int, metodo: String, a: JSONObject) {
        val uri = a.optString("uri").takeIf { it.isNotEmpty() }?.let(Uri::parse)
        when (metodo) {
            "elegirVideos" -> {
                eligiendo = id
                startActivityForResult(
                    Intent(Intent.ACTION_OPEN_DOCUMENT).setType("video/*").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true),
                    VIDEOS,
                )
                return
            }
            "elegirCarpeta" -> {
                eligiendo = id
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), CARPETA)
                return
            }
            "permisoAvisos" -> {
                if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return responder(id, "ok", "granted")
                eligiendo = id
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
                return
            }
            "convertir" -> {
                val nombre = a.getString("nombre")
                val avisos = getSystemService(NotificationManager::class.java)
                val final = if (a.optBoolean("directo")) reservar() else null
                motor.convertir(
                    uri!!, a, final?.second,
                    { p ->
                        responder(id, "progreso", p)
                        if (nombre.isNotEmpty() && trabajando) avisos.notify(1, Trabajo.aviso(this, nombre, (p * 100).toInt()))
                    },
                    { f, mudo -> responder(id, "ok", info(Uri.fromFile(f)).put("mudo", mudo).apply { if (final != null) put("uri", final.first.toString()) }) },
                    { e ->
                        final?.let { descartar(it.first) }
                        fallo(id, e)
                    },
                )
                return
            }
            "cancelar" -> motor.cancelar()
            "trabajar" -> {
                trabajando = a.getBoolean("si")
                if (trabajando) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                val i = Intent(this, Trabajo::class.java)
                if (trabajando) {
                    startForegroundService(i)
                    // Para ver el progreso en la barra. Se pregunta una sola vez; si no, comprime igual
                    val p = getPreferences(MODE_PRIVATE)
                    if (Build.VERSION.SDK_INT >= 33 && !p.getBoolean("avisos", false)) {
                        p.edit().putBoolean("avisos", true).apply()
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
                    }
                } else stopService(i)
            }
            "tenue" -> window.attributes = window.attributes.apply {
                screenBrightness = if (a.getBoolean("si")) 0.01f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            }
            "avisar" -> getSystemService(NotificationManager::class.java).notify(
                2,
                Notification.Builder(this, "fin").setSmallIcon(R.drawable.aviso).setContentTitle(a.getString("titulo"))
                    .setContentText(a.getString("texto")).setStyle(Notification.BigTextStyle().bigText(a.getString("texto")))
                    .setAutoCancel(true).setContentIntent(Trabajo.abrir(this)).build(),
            )
            "cartel" -> Toast.makeText(this, a.getString("texto"), Toast.LENGTH_LONG).show()
            "compartir" -> startActivity(
                Intent.createChooser(
                    Intent(Intent.ACTION_SEND).setType("video/mp4").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        .apply { clipData = android.content.ClipData.newRawUri(null, uri) },
                    null,
                ),
            )
            "ver" -> startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "video/mp4").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            "compartidos" -> {
                val l = compartidos.toList()
                compartidos.clear()
                return responder(id, "ok", JSONArray(l.map(::info)))
            }
        }
        responder(id, "ok", null)
    }

    private fun aparte(metodo: String, a: JSONObject): Any? {
        val uri = a.optString("uri").takeIf { it.isNotEmpty() }?.let(Uri::parse)
        return when (metodo) {
            "archivo" -> info(uri!!)
            "datos" -> motor.datos(uri!!)
            "hevc" -> motor.hevc()
            "x264" -> X264.hay
            "pares" -> motor.pares(uri!!, a.getJSONArray("ts"), a.getDouble("paso"), a.getInt("w"), a.getInt("h"))
            "cuadros" -> motor.cuadros(uri!!)
            "libre" -> motor.carpeta.usableSpace
            "limpiar" -> limpiar()
            // Solo se borran temporales propios y videos que todavía no se publicaron en la galería
            "borrar" -> if (uri!!.scheme == "file") File(motor.carpeta, uri.lastPathSegment!!).delete() else descartar(uri)
            "guardar" -> if (a.getString("carpeta").isEmpty() && uri in reservados) publicar(uri!!, a.getString("nombre")) else guardar(a.getString("nombre"), "video/mp4", a.getString("carpeta")) { o -> contentResolver.openInputStream(uri!!)!!.use { it.copyTo(o, 1 shl 20) } }
            "guardarFoto" -> guardar(a.getString("nombre"), "image/jpeg", "") { it.write(Base64.decode(a.getString("datos"), Base64.DEFAULT)) }
            else -> error("no existe $metodo")
        }
    }

    // ---------- Comprimir directo en la galería ----------

    // Archivos creados en la galería, ocultos hasta que el video esté listo
    private val reservados = java.util.Collections.synchronizedSet(mutableSetOf<Uri>())

    private fun reservar(): Pair<Uri, File>? = runCatching {
        val u = contentResolver.insert(
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, "tmp-${System.currentTimeMillis()}.mp4")
                put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                put(MediaStore.MediaColumns.RELATIVE_PATH, "Movies/Recorta y comprime")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            },
        )!!
        reservados += u
        @Suppress("DEPRECATION")
        val ruta = contentResolver.query(u, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)!!.use { it.moveToFirst(); it.getString(0) }
        val f = File(ruta)
        // El archivo lo tiene que crear la galería: por la ruta, Android dice que ya existe
        contentResolver.openFileDescriptor(u, "rw")!!.close()
        // Si no se puede escribir ahí, se usa un temporal y se copia
        f.outputStream().close()
        u to f
    }.getOrElse {
        reservados.toList().forEach(::descartar)
        null
    }

    private fun descartar(u: Uri) {
        if (reservados.remove(u)) runCatching { contentResolver.delete(u, null, null) }
    }

    private fun publicar(u: Uri, nombre: String): JSONObject {
        contentResolver.update(
            u,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, nombre)
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            },
            null, null,
        )
        reservados -= u
        return info(u)
    }

    /** Borra lo que quedó a medias de la vez anterior. Devuelve si se puede comprimir directo en la galería. */
    private fun limpiar(): Boolean {
        motor.carpeta.listFiles()?.forEach { it.delete() }
        if (Build.VERSION.SDK_INT < 30) return false
        runCatching {
            contentResolver.delete(
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                Bundle().apply {
                    putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_ONLY)
                    putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, "owner_package_name=? AND _display_name LIKE 'tmp-%'")
                    putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, arrayOf(packageName))
                },
            )
        }
        // Se prueba de verdad: de esto depende cuánto espacio se pide
        return reservar()?.also { descartar(it.first) } != null
    }

    /** Guarda en la carpeta elegida, o en la galería si no hay. Android agrega un número si el nombre ya existe. */
    private fun guardar(nombre: String, tipo: String, carpeta: String, escribir: (OutputStream) -> Unit): JSONObject {
        val galeria = carpeta.isEmpty()
        val video = tipo.startsWith("video")
        val destino = if (galeria) {
            contentResolver.insert(
                if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, nombre)
                    put(MediaStore.MediaColumns.MIME_TYPE, tipo)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, (if (video) "Movies" else "Pictures") + "/Recorta y comprime")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                },
            )
        } else {
            val arbol = Uri.parse(carpeta)
            DocumentsContract.createDocument(contentResolver, DocumentsContract.buildDocumentUriUsingTree(arbol, DocumentsContract.getTreeDocumentId(arbol)), tipo, nombre)
        } ?: error("no se pudo crear el archivo")
        try {
            contentResolver.openOutputStream(destino)!!.use(escribir)
            if (galeria) contentResolver.update(destino, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            if (galeria) contentResolver.delete(destino, null, null) else DocumentsContract.deleteDocument(contentResolver, destino)
            throw e
        }
        return info(destino)
    }

    // ---------- Respuestas de los selectores ----------

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(pedido: Int, resultado: Int, d: Intent?) {
        if (pedido == PAGINA) {
            paraPagina?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultado, d))
            paraPagina = null
            return
        }
        val id = eligiendo
        if (resultado != RESULT_OK || d == null) return responder(id, "error", JSONObject().put("name", "AbortError").put("message", "cancelado"))
        intentar(id) {
            if (pedido == CARPETA) {
                val u = d.data!!
                contentResolver.takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                val nombre = DocumentsContract.getTreeDocumentId(u).substringAfter(':').ifEmpty { "Almacenamiento" }
                responder(id, "ok", JSONObject().put("uri", u.toString()).put("name", nombre))
            } else {
                val l = d.clipData?.let { c -> List(c.itemCount) { c.getItemAt(it).uri } } ?: listOfNotNull(d.data)
                // Permiso duradero, para recuperar la cola otro día
                l.forEach { runCatching { contentResolver.takePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
                responder(id, "ok", JSONArray(l.map { JSONObject().put("uri", it.toString()) }))
            }
        }
    }

    override fun onRequestPermissionsResult(pedido: Int, permisos: Array<String>, r: IntArray) {
        if (eligiendo != 0) responder(eligiendo, "ok", if (r.firstOrNull() == PackageManager.PERMISSION_GRANTED) "granted" else "denied")
    }

    companion object {
        const val ORIGEN = "https://appassets.androidplatform.net"
        private const val VIDEOS = 1
        private const val CARPETA = 2
        private const val PAGINA = 3
        private val PANTALLA = setOf(
            "elegirVideos", "elegirCarpeta", "permisoAvisos", "convertir", "cancelar", "trabajar", "tenue", "avisar", "cartel", "compartir", "ver", "compartidos",
        )
        var actual: MainActivity? = null
        private var trabajando = false
    }
}
