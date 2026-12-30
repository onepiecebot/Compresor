package com.onepiecebot.compresor

import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.json.JSONObject
import java.nio.ByteBuffer

/**
 * Busca videos dañados antes de comprimirlos. Recorre todos los datos sin reproducirlos y decodifica solo los cuadros clave.
 * Hace lo mismo que revisar() en el video.js de la web.
 */
class Revision(private val c: Context) {
    private class Danado(val t: Double, val por: String = "") : Exception()

    /** "ok", "duda" si no se pudo terminar, o { t, why } con el momento y el motivo. */
    fun revisar(uri: Uri): Any {
        seguir = true
        val fd = c.contentResolver.openFileDescriptor(uri, "r")!!
        val x = MediaExtractor()
        var claves: Claves? = null
        try {
            try {
                x.setDataSource(fd.fileDescriptor)
            } catch (e: java.io.IOException) {
                throw Danado(0.0)
            }
            val pistas = (0 until x.trackCount).map(x::getTrackFormat)
            val video = pistas.indexOfFirst { it.mime.startsWith("video/") }
            val audio = pistas.indexOfFirst { it.mime.startsWith("audio/") }
            if (video < 0) throw Danado(0.0)
            x.selectTrack(video)
            if (audio >= 0) x.selectTrack(audio)
            val conNal = pistas[video].mime == MediaFormat.MIMETYPE_VIDEO_AVC || pistas[video].mime == MediaFormat.MIMETYPE_VIDEO_HEVC
            claves = Claves.abrir(pistas[video])

            var b = ByteBuffer.allocate(4 shl 20)
            var tVideo = 0L
            var finAudio = -1L
            while (seguir) {
                val pista = x.sampleTrackIndex
                if (pista < 0) break
                val t = x.sampleTime
                val largo = x.sampleSize
                if (largo > MAXIMO) throw Danado(t / 1e6)
                if (largo > b.capacity()) b = ByteBuffer.allocate(largo.toInt())
                b.clear()
                val n = try {
                    x.readSampleData(b, 0)
                } catch (e: IllegalArgumentException) {
                    throw Danado(t / 1e6)
                }
                if (pista == audio) {
                    if (finAudio >= 0 && t - finAudio > 2_000_000) throw Danado(finAudio / 1e6, " (el sonido se corta)")
                    finAudio = t
                } else {
                    tVideo = maxOf(tVideo, t)
                    if (n <= 0 || (conNal && !sano(b.array(), n))) throw Danado(t / 1e6)
                    if (x.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) claves?.probar(b, n, t)
                }
                x.advance()
            }
            if (seguir) {
                claves?.terminar()
                // Ante datos rotos o un archivo cortado, Android deja de leer sin avisar: se nota porque la pista termina antes de tiempo
                if (esMp4(fd)) {
                    if (falta(pistas[video], tVideo) > 1_000_000) throw Danado(tVideo / 1e6)
                    if (audio >= 0 && falta(pistas[audio], finAudio) > 2_000_000) throw Danado(maxOf(finAudio, 0) / 1e6, " (el sonido se corta)")
                }
            }
            return "ok"
        } catch (e: Danado) {
            return JSONObject().put("t", e.t).put("why", e.por)
        } catch (e: MediaCodec.CodecException) {
            // El celular le sacó el decodificador para dárselo a otra app: no dice nada del video
            if (e.errorCode == MediaCodec.CodecException.ERROR_RECLAIMED || e.errorCode == MediaCodec.CodecException.ERROR_INSUFFICIENT_RESOURCE) return "duda"
            return JSONObject().put("t", (claves?.ultimo ?: 0) / 1e6).put("why", "")
        } finally {
            claves?.cerrar()
            x.release()
            fd.close()
        }
    }

    private val MediaFormat.mime get() = getString(MediaFormat.KEY_MIME).orEmpty()

    private fun falta(f: MediaFormat, hasta: Long) = if (f.containsKey(MediaFormat.KEY_DURATION)) f.getLong(MediaFormat.KEY_DURATION) - hasta else 0

    // En otros formatos la duración es la del archivo entero, no la de cada pista
    private fun esMp4(fd: ParcelFileDescriptor): Boolean {
        val b = ByteArray(8)
        return android.system.Os.pread(fd.fileDescriptor, b, 0, 8, 0) == 8 && String(b, 4, 4, Charsets.ISO_8859_1) == "ftyp"
    }

    /** Un cuadro H.264/H.265 es una serie de partes que empiezan con 0 0 1. El primer bit de cada una siempre es cero. */
    private fun sano(d: ByteArray, n: Int): Boolean {
        var partes = 0
        var i = 0
        while (i + 3 < n) {
            if (d[i + 2] < 0 || d[i + 2] > 1) i += 3
            else if (d[i].toInt() == 0 && d[i + 1].toInt() == 0 && d[i + 2].toInt() == 1) {
                if (d[i + 3] < 0) return false
                partes++
                i += 4
            } else i++
        }
        return partes > 0
    }

    /** Decodifica los cuadros clave y descarta la imagen. Si algo está mal, el decodificador lanza CodecException. */
    private class Claves(private val d: MediaCodec) {
        var ultimo = 0L
        private val info = MediaCodec.BufferInfo()
        private var fin = false

        private fun vaciar(espera: Long) {
            while (true) {
                val o = d.dequeueOutputBuffer(info, espera)
                if (o == MediaCodec.INFO_TRY_AGAIN_LATER) return
                if (o >= 0) {
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) fin = true
                    d.releaseOutputBuffer(o, false)
                    if (fin) return
                }
            }
        }

        private fun entrada(): Int {
            // Un decodificador lento no es un video roto: después de 5 segundos se saltea el cuadro
            repeat(50) {
                vaciar(0)
                val i = d.dequeueInputBuffer(100_000)
                if (i >= 0) return i
            }
            return -1
        }

        fun probar(b: ByteBuffer, n: Int, t: Long) {
            val i = entrada()
            if (i < 0) return
            val e = d.getInputBuffer(i)!!
            if (n > e.capacity()) return d.queueInputBuffer(i, 0, 0, t, 0)
            ultimo = t
            e.clear()
            e.put(b.array(), 0, n)
            d.queueInputBuffer(i, 0, n, t, 0)
        }

        fun terminar() {
            val i = entrada()
            if (i < 0) return
            d.queueInputBuffer(i, 0, 0, ultimo, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            repeat(50) { if (!fin) vaciar(100_000) }
        }

        fun cerrar() = d.release()

        companion object {
            /** null si este celular no puede decodificar ese formato: entonces solo se revisan los datos. */
            fun abrir(f: MediaFormat): Claves? {
                var d: MediaCodec? = null
                return try {
                    d = MediaCodec.createByCodecName(MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(f) ?: return null)
                    d.configure(f, null, null, 0)
                    d.start()
                    Claves(d)
                } catch (e: Exception) {
                    d?.release()
                    null
                }
            }
        }
    }

    companion object {
        private const val MAXIMO = 64L shl 20 // ningún cuadro real pesa tanto

        /** Se pone en false para dejar la revisión en curso, por ejemplo si se quitó el video de la lista. */
        @Volatile var seguir = true
    }
}
