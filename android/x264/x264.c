// Enlace entre X264.kt y la biblioteca x264
#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include <x264.h>

typedef struct {
    x264_t *enc;
    x264_picture_t pic;
    int w, h;
} Caja;

#define F(tipo, nombre) JNIEXPORT tipo JNICALL Java_com_onepiecebot_compresor_X264_##nombre

F(jlong, abrir)(JNIEnv *env, jclass c, jint w, jint h, jint fps, jfloat crf, jint kbps) {
    x264_param_t p;
    // «veryfast» ahorra casi lo mismo que «medium» y tarda la mitad
    if (x264_param_default_preset(&p, "veryfast", NULL) < 0) return 0;
    p.i_log_level = X264_LOG_NONE;
    p.i_width = w;
    p.i_height = h;
    p.i_csp = X264_CSP_I420;
    p.i_fps_num = fps;
    p.i_fps_den = 1;
    // La hora de cada cuadro va en microsegundos, como en Android
    p.b_vfr_input = 1;
    p.i_timebase_num = 1;
    p.i_timebase_den = 1000000;
    p.i_keyint_max = fps * 5;
    p.rc.i_rc_method = X264_RC_CRF;
    p.rc.f_rf_constant = crf;
    p.rc.i_vbv_max_bitrate = kbps;
    p.rc.i_vbv_buffer_size = kbps * 2;
    p.b_repeat_headers = 0;
    p.b_annexb = 1;
    p.vui.b_fullrange = 0;
    p.vui.i_colorprim = p.vui.i_transfer = p.vui.i_colmatrix = 1; // BT.709
    if (x264_param_apply_profile(&p, "high") < 0) return 0;
    Caja *k = calloc(1, sizeof *k);
    if (!k) return 0;
    k->w = w;
    k->h = h;
    if (x264_picture_alloc(&k->pic, X264_CSP_I420, w, h) < 0) {
        free(k);
        return 0;
    }
    k->enc = x264_encoder_open(&p);
    if (!k->enc) {
        x264_picture_clean(&k->pic);
        free(k);
        return 0;
    }
    return (jlong)(intptr_t)k;
}

static jbyteArray bytes(JNIEnv *env, const uint8_t *d, int n) {
    jbyteArray a = (*env)->NewByteArray(env, n);
    if (a) (*env)->SetByteArrayRegion(env, a, 0, n, (const jbyte *)d);
    return a;
}

// tipo: 7 = SPS, 8 = PPS
F(jbyteArray, cabecera)(JNIEnv *env, jclass c, jlong id, jint tipo) {
    Caja *k = (Caja *)(intptr_t)id;
    x264_nal_t *nal;
    int n;
    if (x264_encoder_headers(k->enc, &nal, &n) < 0) return NULL;
    for (int i = 0; i < n; i++)
        if (nal[i].i_type == tipo) return bytes(env, nal[i].p_payload, nal[i].i_payload);
    return NULL;
}

// RGBA a YUV 4:2:0, BT.709 de rango limitado. El color de cada bloque es el promedio de sus cuatro puntos
static void convertir(const uint8_t *restrict s, int paso, x264_picture_t *pic, int w, int h) {
    for (int y = 0; y < h; y++) {
        const uint8_t *restrict r = s + (size_t)y * paso;
        uint8_t *restrict o = pic->img.plane[0] + (size_t)y * pic->img.i_stride[0];
        for (int x = 0; x < w; x++) o[x] = (47 * r[4 * x] + 157 * r[4 * x + 1] + 16 * r[4 * x + 2] + 4224) >> 8;
    }
    for (int y = 0; y < h / 2; y++) {
        const uint8_t *restrict a = s + (size_t)2 * y * paso, *restrict b = a + paso;
        uint8_t *restrict u = pic->img.plane[1] + (size_t)y * pic->img.i_stride[1];
        uint8_t *restrict v = pic->img.plane[2] + (size_t)y * pic->img.i_stride[2];
        for (int x = 0; x < w / 2; x++) {
            int R = a[8 * x] + a[8 * x + 4] + b[8 * x] + b[8 * x + 4];
            int G = a[8 * x + 1] + a[8 * x + 5] + b[8 * x + 1] + b[8 * x + 5];
            int B = a[8 * x + 2] + a[8 * x + 6] + b[8 * x + 2] + b[8 * x + 6];
            u[x] = (-26 * R - 86 * G + 112 * B + 131584) >> 10;
            v[x] = (112 * R - 102 * G - 10 * B + 131584) >> 10;
        }
    }
}

// Entra un cuadro (o ninguno, para vaciar) y sale el próximo ya comprimido, o null si todavía no hay.
// info: hora de lo que sale, si es un cuadro clave y cuántos quedan adentro (-1 si falló)
F(jbyteArray, codificar)(JNIEnv *env, jclass c, jlong id, jobject rgba, jint paso, jlong us, jlongArray info) {
    Caja *k = (Caja *)(intptr_t)id;
    x264_picture_t sale, *entra = NULL;
    x264_nal_t *nal;
    int cuantos;
    if (rgba) {
        const uint8_t *d = (*env)->GetDirectBufferAddress(env, rgba);
        if (!d) return NULL;
        convertir(d, paso, &k->pic, k->w, k->h);
        k->pic.i_pts = us;
        k->pic.i_type = X264_TYPE_AUTO;
        entra = &k->pic;
    }
    int n = x264_encoder_encode(k->enc, &nal, &cuantos, entra, &sale);
    jlong r[3] = {n > 0 ? sale.i_pts : 0, n > 0 && sale.b_keyframe, n < 0 ? -1 : x264_encoder_delayed_frames(k->enc)};
    (*env)->SetLongArrayRegion(env, info, 0, 3, r);
    return n > 0 ? bytes(env, nal[0].p_payload, n) : NULL;
}

F(void, cerrar)(JNIEnv *env, jclass c, jlong id) {
    Caja *k = (Caja *)(intptr_t)id;
    x264_encoder_close(k->enc);
    x264_picture_clean(&k->pic);
    free(k);
}
